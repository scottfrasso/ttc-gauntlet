import type { FastifyInstance } from "fastify";
import type { MockSmsState } from "../app.js";
import { computeSegments } from "../segments.js";
import { toMessageResource, type MessageRecord } from "../store.js";
import {
  buildChaosedDeliveryContext,
  buildStatusCallbackFields,
  deliverChaosedWebhook,
} from "../webhooks.js";

/**
 * The candidate-facing, Twilio-shaped Messages API:
 *   POST /2010-04-01/Accounts/:AccountSid/Messages.json
 *   GET  /2010-04-01/Accounts/:AccountSid/Messages/:Sid.json
 *   GET  /2010-04-01/Accounts/:AccountSid/Messages.json
 * plus the lifecycle scheduling (queued -> sent -> delivered) and the
 * chaos-driven race between the "delivered" callback and this endpoint's
 * own HTTP response (chaos capability #4).
 */

interface TwilioErrorBody {
  code: number;
  message: string;
  more_info: string;
  status: number;
}

/** Twilio-ish error codes. Real Twilio uses these ranges; exact numbers
 * beyond auth (20003) and unknown-resource (20404) aren't load-bearing —
 * any sensible Twilio code is fine here. */
function twilioError(code: number, message: string, status: number): TwilioErrorBody {
  return { code, message, more_info: `https://www.twilio.com/docs/errors/${code}`, status };
}

function parseBasicAuth(header: string | undefined): { username: string; password: string } | undefined {
  if (!header || !header.startsWith("Basic ")) return undefined;
  const decoded = Buffer.from(header.slice("Basic ".length), "base64").toString("utf8");
  const sep = decoded.indexOf(":");
  if (sep === -1) return undefined;
  return { username: decoded.slice(0, sep), password: decoded.slice(sep + 1) };
}

/**
 * Runs the queued -> sent -> delivered lifecycle for `record`. Chaos
 * actions for the "sent" and "delivered" status callbacks are resolved
 * ONCE, right now (creation time) — not when their timers eventually
 * fire — so `nth` occurrence counting depends only on request arrival
 * order, not on timer-firing jitter, and so we already know before any
 * timer runs whether "delivered" carries `race-before-response`.
 *
 * Returns a promise that resolves once it's safe for the caller to send
 * the send-response: immediately (lifecycle continues in the background)
 * unless `race-before-response` matched the delivered callback, in which
 * case it resolves only after that callback's primary delivery attempt
 * has completed (or failed) — chaos capability #4. `deliverWithRetry`
 * itself already decouples any retry from that primary attempt, so this
 * never holds the response through a 5s retry wait or a second delivery
 * timeout.
 *
 * Each stage reports whether it actually ran to completion (`true`) or
 * was cut short by `/admin/reset` cancelling its `timers.sleep()`
 * (`false`). A cancelled stage does not touch `record` further and does
 * not attempt the next stage — the background (non-race) chain just
 * stops silently (fine, per the brief), and the race path's `run()`
 * settles immediately so the held-open send response can return
 * promptly instead of hanging until the client's own timeout.
 */
function scheduleLifecycle(state: MockSmsState, record: MessageRecord): Promise<void> {
  const sentActions = record.statusCallbackUrl ? state.chaos.match("status-callback", "sent") : [];
  const deliveredActions = record.statusCallbackUrl
    ? state.chaos.match("status-callback", "delivered")
    : [];
  const race = deliveredActions.some((a) => a.type === "race-before-response");

  const advanceToSent = async (): Promise<boolean> => {
    const completed = await state.timers.sleep(state.config.sentDelayMs);
    if (!completed) return false;
    state.store.setStatus(record.sid, "sent");
    state.eventLog.log("message.status", { sid: record.sid, status: "sent" });
    if (record.statusCallbackUrl) {
      await deliverChaosedWebhook(
        "status-callback",
        record.statusCallbackUrl,
        buildStatusCallbackFields(record, "sent"),
        sentActions,
        buildChaosedDeliveryContext(state),
        { messageSid: record.sid, status: "sent" },
      );
    }
    return true;
  };

  const advanceToDelivered = async (): Promise<boolean> => {
    const completed = await state.timers.sleep(state.config.deliveredDelayMs);
    if (!completed) return false;
    state.store.setStatus(record.sid, "delivered");
    state.eventLog.log("message.status", { sid: record.sid, status: "delivered" });
    if (record.statusCallbackUrl) {
      await deliverChaosedWebhook(
        "status-callback",
        record.statusCallbackUrl,
        buildStatusCallbackFields(record, "delivered"),
        deliveredActions,
        buildChaosedDeliveryContext(state),
        { messageSid: record.sid, status: "delivered" },
      );
    }
    return true;
  };

  const run = async (): Promise<void> => {
    const sentCompleted = await advanceToSent();
    if (!sentCompleted) return;
    await advanceToDelivered();
  };

  if (race) {
    return run();
  }

  void run();
  return Promise.resolve();
}

export function registerPublicRoutes(app: FastifyInstance, state: MockSmsState): void {
  void app.register(
    async (instance) => {
      instance.addHook("preHandler", async (request, reply) => {
        const { AccountSid } = request.params as { AccountSid: string };
        if (AccountSid !== state.config.accountSid) {
          await reply
            .code(404)
            .send(twilioError(20404, "The requested resource was not found", 404));
          return;
        }
        const creds = parseBasicAuth(request.headers.authorization);
        if (!creds || creds.username !== state.config.accountSid || creds.password !== state.config.authToken) {
          await reply.code(401).send(twilioError(20003, "Authenticate", 401));
        }
      });

      instance.post("/Accounts/:AccountSid/Messages.json", async (request, reply) => {
        const body = (request.body ?? {}) as Record<string, string>;
        const to = body.To;
        const from = body.From;
        const messageBody = body.Body;
        const statusCallback = body.StatusCallback;

        if (!to) {
          await reply.code(400).send(twilioError(21604, "'To' number is required", 400));
          return;
        }
        if (!from) {
          await reply.code(400).send(twilioError(21603, "'From' number is required", 400));
          return;
        }
        if (messageBody === undefined || messageBody === "") {
          await reply.code(400).send(twilioError(21602, "'Body' is required", 400));
          return;
        }

        const sendActions = state.chaos.match("send");
        const httpError = sendActions.find((a) => a.type === "http-error");
        if (httpError && httpError.type === "http-error") {
          state.eventLog.log("chaos.applied", { on: "send", action: httpError, to, from });
          if (httpError.retryAfterSec !== undefined) {
            reply.header("Retry-After", String(httpError.retryAfterSec));
          }
          const code = httpError.status === 429 ? 20429 : 20500;
          const message = httpError.status === 429 ? "Too Many Requests" : "Internal Server Error";
          state.eventLog.log("send.rejected", { to, from, status: httpError.status });
          await reply.code(httpError.status).send(twilioError(code, message, httpError.status));
          return;
        }

        const { charset, numSegments } = computeSegments(messageBody);
        const record = state.store.create({
          accountSid: state.config.accountSid,
          from,
          to,
          body: messageBody,
          numSegments,
          direction: "outbound-api",
          status: "queued",
          statusCallbackUrl: statusCallback,
        });

        state.eventLog.log("send.accepted", {
          sid: record.sid,
          to,
          from,
          body: messageBody,
          charset,
          numSegments,
        });

        // Snapshot the response body NOW, while `record.status` is still
        // "queued" — real Twilio always returns "queued" from the send
        // call itself, even when race-before-response holds this request
        // open while the lifecycle races ahead to "delivered" in the
        // background. `toMessageResource` copies primitive fields into a
        // fresh object, so later mutations to `record` (via
        // `store.setStatus`) don't retroactively change this snapshot.
        const responseBody = toMessageResource(record);

        await scheduleLifecycle(state, record);

        await reply.code(201).send(responseBody);
      });

      instance.get("/Accounts/:AccountSid/Messages/:Sid.json", async (request, reply) => {
        const { Sid } = request.params as { Sid: string };
        const record = state.store.get(Sid);
        if (!record) {
          await reply.code(404).send(twilioError(20404, "The requested resource was not found", 404));
          return;
        }
        await reply.send(toMessageResource(record));
      });

      instance.get("/Accounts/:AccountSid/Messages.json", async (request, reply) => {
        const query = request.query as Record<string, string>;
        const result = state.store.list({
          to: query.To,
          from: query.From,
          pageSize: query.PageSize ? Number(query.PageSize) : undefined,
          page: query.Page ? Number(query.Page) : undefined,
        });
        await reply.send({
          messages: result.messages.map(toMessageResource),
          page: result.page,
          page_size: result.pageSize,
        });
      });
    },
    { prefix: "/2010-04-01" },
  );
}
