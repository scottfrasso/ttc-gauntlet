import type { EventLog } from "@gauntlet/shared";
import { randInt } from "@gauntlet/shared";
import { computeTwilioSignature } from "./signature.js";
import type { ChaosAction, ChaosEngine, ChaosTarget } from "./chaos.js";
import type { MessageRecord, MessageStatus } from "./store.js";

/**
 * Webhook delivery machinery: a cancellable timer registry (so
 * `/admin/reset` can drop every pending callback/retry/jitter timer), the
 * raw signed-POST-with-retry primitive, and a chaos-aware wrapper that
 * layers drop/delay/duplicate on top of it. Orchestration of *when* a
 * webhook fires (lifecycle scheduling, the send-response race) lives in
 * the routes layer, which composes these primitives.
 */

/** Tracks every pending `setTimeout` so `/admin/reset` can cancel them all.
 *
 * `sleep()`'s promise MUST settle when `cancelAll()` fires, even though
 * the underlying timer never runs its callback — otherwise a caller that
 * `await`s a sleep (the race-before-response path awaits the full
 * lifecycle chain, which awaits these sleeps) hangs forever on a reset
 * landing mid-wait. `schedule()`'s plain callback form has no such
 * promise to settle, so a cancelled `schedule()` just silently never
 * fires its callback — that's the correct, harmless outcome for e.g. a
 * background duplicate resend. */
export class TimerRegistry {
  private readonly handles = new Set<NodeJS.Timeout>();
  private readonly onCancel = new Map<NodeJS.Timeout, () => void>();

  schedule(fn: () => void, ms: number): NodeJS.Timeout {
    const handle = setTimeout(() => {
      this.handles.delete(handle);
      this.onCancel.delete(handle);
      fn();
    }, ms);
    this.handles.add(handle);
    return handle;
  }

  /** Resolves `true` once `ms` elapses normally, or `false` immediately
   * if `cancelAll()` fires first. Callers that hold something open across
   * a sleep (an HTTP response, another delivery) MUST check the result
   * and bail out on `false` rather than proceeding as if time had
   * actually passed. */
  sleep(ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const handle = this.schedule(() => resolve(true), ms);
      this.onCancel.set(handle, () => resolve(false));
    });
  }

  cancelAll(): void {
    for (const handle of this.handles) {
      clearTimeout(handle);
      this.onCancel.get(handle)?.();
    }
    this.handles.clear();
    this.onCancel.clear();
  }
}

interface RawPostResult {
  ok: boolean;
  status?: number;
  error?: string;
}

async function postForm(
  url: string,
  authToken: string,
  fields: Record<string, string>,
  timeoutMs: number,
): Promise<RawPostResult> {
  const signature = computeTwilioSignature(authToken, url, fields);
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "X-Twilio-Signature": signature },
      body: new URLSearchParams(fields),
      signal: controller.signal,
    });
    return { ok: res.status >= 200 && res.status < 300, status: res.status };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timeoutHandle);
  }
}

export interface DeliverWithRetryOptions {
  kind: ChaosTarget;
  url: string;
  authToken: string;
  fields: Record<string, string>;
  timeoutMs: number;
  retryDelayMs: number;
  timers: TimerRegistry;
  eventLog: EventLog;
  meta: Record<string, unknown>;
}

/**
 * POSTs the signed webhook once; on non-2xx or timeout, waits
 * `retryDelayMs` and tries exactly once more. Every attempt, the retry
 * itself, and the final outcome are logged so `/admin/events` shows the
 * full story.
 *
 * The returned promise settles once attempt 1 is initiated AND completed
 * (or failed) — it does NOT wait for the retry. The retry (if needed)
 * continues as a detached background task. This matters for
 * race-before-response: that capability holds
 * the send response open only for the delivered callback's *first*
 * delivery attempt, never through a 5s retry wait plus a second
 * `timeoutMs` window on top of it — callers that DO want to know the
 * final outcome (there currently are none) should read the event log.
 */
export async function deliverWithRetry(opts: DeliverWithRetryOptions): Promise<void> {
  const { kind, url, authToken, fields, timeoutMs, retryDelayMs, timers, eventLog, meta } = opts;

  const attempt1 = await postForm(url, authToken, fields, timeoutMs);
  eventLog.log("webhook.attempt", {
    kind,
    url,
    attempt: 1,
    ok: attempt1.ok,
    statusCode: attempt1.status ?? null,
    error: attempt1.error ?? null,
    ...meta,
  });
  if (attempt1.ok) {
    eventLog.log("webhook.delivered", { kind, url, attempts: 1, ...meta });
    return;
  }

  eventLog.log("webhook.retry", { kind, url, afterMs: retryDelayMs, ...meta });
  void (async () => {
    const completed = await timers.sleep(retryDelayMs);
    if (!completed) {
      // /admin/reset cancelled the retry wait — nothing more to do; the
      // primary attempt's failure is already logged above.
      eventLog.log("webhook.retry_cancelled", { kind, url, ...meta });
      return;
    }

    const attempt2 = await postForm(url, authToken, fields, timeoutMs);
    eventLog.log("webhook.attempt", {
      kind,
      url,
      attempt: 2,
      ok: attempt2.ok,
      statusCode: attempt2.status ?? null,
      error: attempt2.error ?? null,
      ...meta,
    });
    eventLog.log(attempt2.ok ? "webhook.delivered" : "webhook.failed", {
      kind,
      url,
      attempts: 2,
      ...meta,
    });
  })();
}

export interface ChaosedDeliveryContext {
  authToken: string;
  timers: TimerRegistry;
  chaos: ChaosEngine;
  requestTimeoutMs: number;
  retryDelayMs: number;
  eventLog: EventLog;
}

/** Minimal shape a ChaosedDeliveryContext can be built from — matches
 * (a subset of) `MockSmsState` from app.ts, without importing its type
 * here (this module sits below the routes layer). Both routes/public.ts
 * and routes/admin.ts built this identically inline; centralized here so
 * there's one definition. */
export interface ChaosedContextSource {
  config: { authToken: string; requestTimeoutMs: number; retryDelayMs: number };
  timers: TimerRegistry;
  chaos: ChaosEngine;
  eventLog: EventLog;
}

export function buildChaosedDeliveryContext(source: ChaosedContextSource): ChaosedDeliveryContext {
  return {
    authToken: source.config.authToken,
    timers: source.timers,
    chaos: source.chaos,
    requestTimeoutMs: source.config.requestTimeoutMs,
    retryDelayMs: source.config.retryDelayMs,
    eventLog: source.eventLog,
  };
}

function pick<T extends ChaosAction["type"]>(
  actions: ChaosAction[],
  type: T,
): Extract<ChaosAction, { type: T }> | undefined {
  return actions.find((a) => a.type === type) as Extract<ChaosAction, { type: T }> | undefined;
}

/**
 * Delivers one webhook (inbound message or status callback) honoring
 * whichever chaos actions already matched this occurrence (`actions` —
 * resolved by the caller via `ChaosEngine.match`, see routes for why
 * resolution happens at occurrence-decision time rather than here).
 * Handles drop, seeded delay jitter, and post-delivery duplicate resend.
 * `race-before-response` has no special handling here: the caller decides
 * whether to `await` this call before responding or fire it via a timer —
 * this function just resolves once the *primary* delivery attempt(s) have
 * completed (or failed), which is exactly what the race needs.
 */
export async function deliverChaosedWebhook(
  kind: ChaosTarget,
  url: string,
  fields: Record<string, string>,
  actions: ChaosAction[],
  ctx: ChaosedDeliveryContext,
  meta: Record<string, unknown>,
): Promise<void> {
  for (const action of actions) {
    ctx.eventLog.log("chaos.applied", { on: kind, action, ...meta });
  }

  if (pick(actions, "drop")) {
    ctx.eventLog.log("webhook.dropped", { kind, url, ...meta });
    return;
  }

  const delay = pick(actions, "delay");
  if (delay) {
    const jitterMs = randInt(() => ctx.chaos.random(), delay.minMs, delay.maxMs);
    const completed = await ctx.timers.sleep(jitterMs);
    if (!completed) {
      // /admin/reset cancelled the jitter wait before it elapsed.
      ctx.eventLog.log("webhook.delay_cancelled", { kind, url, ...meta });
      return;
    }
  }

  await deliverWithRetry({
    kind,
    url,
    authToken: ctx.authToken,
    fields,
    timeoutMs: ctx.requestTimeoutMs,
    retryDelayMs: ctx.retryDelayMs,
    timers: ctx.timers,
    eventLog: ctx.eventLog,
    meta,
  });

  const duplicate = pick(actions, "duplicate");
  if (duplicate) {
    ctx.timers.schedule(() => {
      void deliverWithRetry({
        kind,
        url,
        authToken: ctx.authToken,
        fields,
        timeoutMs: ctx.requestTimeoutMs,
        retryDelayMs: ctx.retryDelayMs,
        timers: ctx.timers,
        eventLog: ctx.eventLog,
        meta: { ...meta, duplicate: true },
      });
    }, duplicate.delayMs);
  }
}

export function buildStatusCallbackFields(
  message: MessageRecord,
  status: MessageStatus,
): Record<string, string> {
  return {
    MessageStatus: status,
    MessageSid: message.sid,
    To: message.to,
    From: message.from,
  };
}

export function buildInboundWebhookFields(message: MessageRecord): Record<string, string> {
  return {
    MessageSid: message.sid,
    AccountSid: message.accountSid,
    From: message.from,
    To: message.to,
    Body: message.body,
    NumSegments: String(message.numSegments),
    NumMedia: "0",
  };
}
