import type { AppliedAction, ChaosTarget } from "./chaos.js";
import type { JankairState } from "./app.js";

/**
 * Per-request chaos entry point. Every public API handler calls this
 * FIRST: `latency` and `stall` are timing actions and contracts.md
 * requires them to be applied BEFORE the handler runs, and matching here
 * is also what bumps the `nth` occurrence counters in a stable,
 * request-ordered way.
 *
 * The returned actions are the non-timing ones (`empty-results`,
 * `sold-out`, `error-after-create`) for the handler to act on.
 *
 * Sleeps go through the timer registry so `/api/admin/reset` can settle a
 * request parked in an 8s stall. A cancelled sleep resolves early and the
 * handler then runs normally: the caller gets a fast, correct response
 * instead of hanging until the stall it was never going to finish.
 */
export async function beginRequest(
  state: JankairState,
  target: ChaosTarget,
): Promise<AppliedAction[]> {
  const applied = state.chaos.match(target);
  const remaining: AppliedAction[] = [];

  for (const entry of applied) {
    if (entry.action.type === "latency") {
      const ms = state.chaos.randomInt(entry.action.minMs, entry.action.maxMs);
      logApplied(state, target, entry, { ms });
      await state.timers.sleep(ms);
    } else if (entry.action.type === "stall") {
      logApplied(state, target, entry, { ms: entry.action.ms });
      await state.timers.sleep(entry.action.ms);
    } else {
      remaining.push(entry);
    }
  }
  return remaining;
}

/** Logs a `chaos.applied` event naming the rule and what it hit. All
 * values here are seeded or static — never wall-clock — so the log stays
 * byte-stable across identically-scripted runs. */
export function logApplied(
  state: Pick<JankairState, "eventLog">,
  target: ChaosTarget,
  entry: AppliedAction,
  details: Record<string, unknown> = {},
): void {
  state.eventLog.log("chaos.applied", {
    rule: { on: entry.target, ...(entry.nth !== undefined ? { nth: entry.nth } : {}) },
    action: entry.action.type,
    target,
    ...details,
  });
}

export function findAction<T extends AppliedAction["action"]["type"]>(
  actions: AppliedAction[],
  type: T,
): (AppliedAction & { action: Extract<AppliedAction["action"], { type: T }> }) | undefined {
  return actions.find((a) => a.action.type === type) as
    | (AppliedAction & { action: Extract<AppliedAction["action"], { type: T }> })
    | undefined;
}
