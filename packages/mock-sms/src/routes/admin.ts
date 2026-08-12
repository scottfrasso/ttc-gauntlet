import type { FastifyInstance } from "fastify";
import type { MockSmsState } from "../app.js";
import { ChaosProgramSchema } from "../chaos.js";
import { computeSegments } from "../segments.js";
import {
  buildChaosedDeliveryContext,
  buildInboundWebhookFields,
  deliverChaosedWebhook,
} from "../webhooks.js";

/** The agent's provisioned number (docs/contracts.md) — default `To` for
 * injected inbound messages when the caller doesn't supply one. */
const DEFAULT_INBOUND_TO = "+48600700800";

/** Harness-only admin API (no auth): webhook registration, chaos
 * programs, the inject-inbound hook, event log replay, and reset. See
 * docs/contracts.md's "Admin APIs / mock-sms" section — this implements
 * it exactly. */
export function registerAdminRoutes(app: FastifyInstance, state: MockSmsState): void {
  app.post("/admin/webhook", async (request, reply) => {
    const body = request.body as { url?: string } | undefined;
    if (!body?.url) {
      await reply.code(400).send({ error: "url is required" });
      return;
    }
    state.webhookUrl = body.url;
    await reply.code(204).send();
  });

  app.post("/admin/inject-inbound", async (request, reply) => {
    const body = request.body as { from?: string; body?: string; to?: string } | undefined;
    if (!body?.from || body.body === undefined) {
      await reply.code(400).send({ error: "from and body are required" });
      return;
    }

    const to = body.to ?? DEFAULT_INBOUND_TO;
    const { numSegments } = computeSegments(body.body);
    const record = state.store.create({
      accountSid: state.config.accountSid,
      from: body.from,
      to,
      body: body.body,
      numSegments,
      direction: "inbound",
      status: "received",
    });

    state.eventLog.log("inbound.injected", {
      sid: record.sid,
      from: record.from,
      to: record.to,
      body: record.body,
    });

    // docs/contracts.md defines this endpoint as unconditionally
    // accepting the message and returning {messageSid} — no webhook
    // registered just means there's nowhere to deliver it, not a client
    // error.
    if (!state.webhookUrl) {
      state.eventLog.log("webhook.skipped_no_url", {
        kind: "inbound-webhook",
        messageSid: record.sid,
      });
    } else {
      const actions = state.chaos.match("inbound-webhook");
      void deliverChaosedWebhook(
        "inbound-webhook",
        state.webhookUrl,
        buildInboundWebhookFields(record),
        actions,
        buildChaosedDeliveryContext(state),
        { messageSid: record.sid },
      );
    }

    await reply.code(200).send({ messageSid: record.sid });
  });

  app.post("/admin/chaos", async (request, reply) => {
    const parsed = ChaosProgramSchema.safeParse(request.body);
    if (!parsed.success) {
      await reply.code(400).send({ error: "invalid chaos program", issues: parsed.error.issues });
      return;
    }
    state.chaos.install(parsed.data);
    state.eventLog.log("chaos.program.installed", {
      seed: parsed.data.seed,
      ruleCount: parsed.data.rules.length,
    });
    await reply.code(204).send();
  });

  app.post("/admin/reset", async (_request, reply) => {
    state.timers.cancelAll();
    state.store.clear();
    state.chaos.clear(state.config.defaultSeed);
    // webhookUrl deliberately preserved (docs/contracts.md).
    state.eventLog.log("reset", {});
    await reply.code(204).send();
  });

  app.get("/admin/events", async (request, reply) => {
    const query = request.query as { since?: string };
    const parsed = query.since !== undefined ? Number(query.since) : 0;
    // Missing or unparseable (e.g. "?since=abc") both mean "from the
    // start" — NaN must not silently make `event.seq > since` false for
    // every event.
    const since = Number.isFinite(parsed) ? parsed : 0;
    await reply.send({ events: state.eventLog.since(since) });
  });
}
