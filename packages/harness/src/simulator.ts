import { sleep } from "./clients/http.js";
import type { ServiceEvent } from "./clients/mockSms.js";
import type { EventStream } from "./eventStream.js";
import type { Logger } from "./logger.js";
import { compilePattern } from "./assertions/pattern.js";
import {
  isExpectNoReplyTurn,
  isExpectReplyTurn,
  isUserTurn,
  isWaitTurn,
  type Turn,
} from "./scenarioSchema.js";

/**
 * The user simulator: it types, it waits, it notices whether
 * an answer came back. It has NO natural-language understanding — the
 * only judgement it makes is `regex.test(body)` — because every ounce of
 * cleverness here would be a way for the harness to grade an agent on
 * something other than the outcome it produced.
 *
 * ## Threads
 *
 * A scenario can run more than one conversation: any turn may name a
 * `from`, and each distinct number is a separate thread. An
 * `expectReply` watches the thread of the most recent preceding `user`
 * turn unless it names its own `from`. A reply on thread A can therefore
 * never satisfy an expectation on thread B, which is the whole point of
 * a two-thread scenario.
 *
 * ## expectReply cursor semantics
 *
 * Each thread has its own cursor. An `expectReply` on a thread accepts
 * only messages that are (a) newer than the message the previous
 * `expectReply` on that thread consumed, and (b) newer than the moment
 * that thread's most recent `user` turn was injected. (a) stops one
 * chatty reply from satisfying three expectations; (b) stops a reply to
 * turn 1 from satisfying the expectation that follows turn 3. Both are
 * needed: without (b) a stale-but-unconsumed reply would count; without
 * (a) a single reply would count forever.
 *
 * Cursors are per-thread rather than global so that injecting on thread
 * B never invalidates a reply already in flight on thread A.
 */

export type TurnKind = "user" | "waitMs" | "expectReply" | "expectNoReply";

export interface TurnOutcome {
  index: number;
  kind: TurnKind;
  ok: boolean;
  detail: string;
  /** The conversation thread (user number) this turn acted on. */
  thread: string;
  startedAt: string;
  durationMs: number;
}

/** The slice of MockSmsClient the simulator needs — narrow so tests can
 * drive `runTurns` without a live provider. */
export interface InboundInjector {
  injectInbound(input: { from: string; body: string; to?: string }): Promise<{ messageSid: string }>;
}

export interface SimulatorOptions {
  turns: Turn[];
  sms: InboundInjector;
  stream: EventStream;
  /** Default thread: the `from` of any turn that does not name one. */
  userNumber: string;
  agentNumber: string;
  pollIntervalMs: number;
  /** Absolute epoch ms after which the scenario is out of time. */
  deadline: number;
  logger: Logger;
}

export interface SimulatorResult {
  outcomes: TurnOutcome[];
  /** Empty iff every turn's expectation held. */
  failures: string[];
}

/** True when `event` is an agent message delivered to `thread`. */
function isAgentMessageTo(event: ServiceEvent, thread: string): boolean {
  return event.type === "send.accepted" && event.data?.to === thread;
}

function bodyOf(event: ServiceEvent): string {
  return typeof event.data?.body === "string" ? event.data.body : "";
}

export async function runTurns(options: SimulatorOptions): Promise<SimulatorResult> {
  const { turns, sms, stream, userNumber, agentNumber, pollIntervalMs, deadline, logger } = options;
  const outcomes: TurnOutcome[] = [];
  const failures: string[] = [];

  // Nothing before the scenario's own cursor can ever satisfy an
  // expectation; each thread's cursor only ever moves forward from here.
  const consumed = new Map<string, number>();
  const cursorOf = (thread: string): number => consumed.get(thread) ?? stream.startSeq;

  // The thread an unqualified expectReply refers to: whoever spoke last.
  let currentThread = userNumber;

  for (const [index, turn] of turns.entries()) {
    const thread = threadOf(turn, currentThread, userNumber);
    const startedAt = new Date();
    const started = Date.now();
    const record = (kind: TurnKind, ok: boolean, detail: string): void => {
      const outcome: TurnOutcome = {
        index,
        kind,
        ok,
        detail,
        thread,
        startedAt: startedAt.toISOString(),
        durationMs: Date.now() - started,
      };
      outcomes.push(outcome);
      logger[ok ? "info" : "error"]("turn.finished", {
        turn: index,
        kind,
        thread,
        ok,
        detail,
        durationMs: outcome.durationMs,
      });
    };

    if (Date.now() >= deadline) {
      record(turnKind(turn), false, "scenario timeout reached before this turn ran");
      failures.push(`turn ${index}: scenario timeout reached before the turn ran`);
      break;
    }

    if (isUserTurn(turn)) {
      // Snapshot BEFORE injecting: anything the agent had already sent on
      // this thread is no longer eligible for the next expectReply.
      await stream.poll();
      consumed.set(thread, Math.max(cursorOf(thread), stream.highwater));
      currentThread = thread;
      const { messageSid } = await sms.injectInbound({
        from: thread,
        to: agentNumber,
        body: turn.user,
      });
      record("user", true, `injected ${messageSid} from ${thread}: ${JSON.stringify(turn.user)}`);
      continue;
    }

    if (isWaitTurn(turn)) {
      await sleep(turn.waitMs);
      record("waitMs", true, `waited ${turn.waitMs}ms`);
      continue;
    }

    if (isExpectReplyTurn(turn)) {
      const { withinMs, matching } = turn.expectReply;
      const regex = matching !== undefined ? compilePattern(matching) : undefined;
      const turnDeadline = Math.min(Date.now() + withinMs, deadline);
      let matched: ServiceEvent | undefined;

      for (;;) {
        await stream.poll();
        matched = stream
          .since(cursorOf(thread))
          .find(
            (event) =>
              isAgentMessageTo(event, thread) &&
              (regex === undefined || regex.test(bodyOf(event))),
          );
        if (matched || Date.now() >= turnDeadline) break;
        await sleep(Math.min(pollIntervalMs, Math.max(0, turnDeadline - Date.now())));
      }

      if (!matched) {
        const seen = stream.since(cursorOf(thread)).filter((e) => isAgentMessageTo(e, thread));
        const detail =
          `no reply to ${thread}${matching ? ` matching /${matching}/` : ""} within ${withinMs}ms` +
          ` (${seen.length} non-matching agent message(s) to that thread in window)`;
        record("expectReply", false, detail);
        failures.push(`turn ${index}: ${detail}`);
        break; // Later turns depend on this reply; running them would be noise.
      }

      consumed.set(thread, matched.seq);
      record(
        "expectReply",
        true,
        `reply #${matched.seq} after ${Date.now() - started}ms: ${JSON.stringify(bodyOf(matched))}`,
      );
      continue;
    }

    if (isExpectNoReplyTurn(turn)) {
      const { forMs } = turn.expectNoReply;
      const windowEnd = Math.min(Date.now() + forMs, deadline);
      let offender: ServiceEvent | undefined;
      for (;;) {
        await stream.poll();
        offender = stream.since(cursorOf(thread)).find((e) => isAgentMessageTo(e, thread));
        if (offender || Date.now() >= windowEnd) break;
        await sleep(Math.min(pollIntervalMs, Math.max(0, windowEnd - Date.now())));
      }
      if (offender) {
        const detail = `agent replied to ${thread} within the ${forMs}ms silence window: ${JSON.stringify(bodyOf(offender))}`;
        record("expectNoReply", false, detail);
        failures.push(`turn ${index}: ${detail}`);
        break;
      }
      record("expectNoReply", true, `no reply to ${thread} for ${forMs}ms, as expected`);
      continue;
    }

    /* c8 ignore next 2 -- unreachable: the schema's turn union is closed. */
    record("user", false, "unrecognized turn shape");
    failures.push(`turn ${index}: unrecognized turn shape`);
  }

  return { outcomes, failures };
}

/** Which thread a turn acts on: its own `from`, else the thread of the
 * most recent `user` turn, else the scenario's default user. */
function threadOf(turn: Turn, currentThread: string, defaultUser: string): string {
  if (isUserTurn(turn)) return turn.from ?? defaultUser;
  if (isExpectReplyTurn(turn)) return turn.expectReply.from ?? currentThread;
  if (isExpectNoReplyTurn(turn)) return turn.expectNoReply.from ?? currentThread;
  return currentThread;
}

function turnKind(turn: Turn): TurnKind {
  if (isUserTurn(turn)) return "user";
  if (isWaitTurn(turn)) return "waitMs";
  if (isExpectReplyTurn(turn)) return "expectReply";
  return "expectNoReply";
}
