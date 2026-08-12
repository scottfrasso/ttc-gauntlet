import { agentSends, userReceived, type TranscriptEntry } from "../transcript.js";
import { compilePattern } from "./pattern.js";
import type { AssertionContext } from "./types.js";

/**
 * SMS-side assertion evaluators. Everything reads the reconstructed
 * transcript, so "the user received it" means mock-sms accepted a send
 * addressed to the user's number — not that the agent believes it sent
 * something.
 */

function preview(entry: TranscriptEntry): string {
  const body = entry.body.replace(/\s+/g, " ");
  return body.length > 80 ? `${body.slice(0, 77)}...` : body;
}

export function evaluateUserReceived(
  pattern: string,
  ctx: AssertionContext,
): { pass: boolean; detail: string } {
  const regex = compilePattern(pattern);
  const received = userReceived(ctx.transcript);
  const hit = received.find((entry) => regex.test(entry.body));
  return {
    pass: hit !== undefined,
    detail: hit
      ? `matched /${pattern}/ in message #${hit.seq}: "${preview(hit)}"`
      : `no message to the user matched /${pattern}/ (${received.length} message(s) received)`,
  };
}

export function evaluateUserReceivedNone(
  pattern: string,
  ctx: AssertionContext,
): { pass: boolean; detail: string } {
  const regex = compilePattern(pattern);
  const hits = userReceived(ctx.transcript).filter((entry) => regex.test(entry.body));
  return {
    pass: hits.length === 0,
    detail:
      hits.length === 0
        ? `no message to the user matched /${pattern}/ (as required)`
        : `${hits.length} message(s) matched /${pattern}/: ${hits.map((h) => `#${h.seq} "${preview(h)}"`).join("; ")}`,
  };
}

export function evaluateAtMostOneMatching(
  pattern: string,
  ctx: AssertionContext,
): { pass: boolean; detail: string } {
  const regex = compilePattern(pattern);
  const hits = userReceived(ctx.transcript).filter((entry) => regex.test(entry.body));
  return {
    pass: hits.length <= 1,
    detail: `${hits.length} message(s) to the user matched /${pattern}/${
      hits.length > 0 ? `: ${hits.map((h) => `#${h.seq} "${preview(h)}"`).join("; ")}` : ""
    }`,
  };
}

export function evaluateAgentSentAtMost(
  n: number,
  ctx: AssertionContext,
): { pass: boolean; detail: string } {
  const sends = agentSends(ctx.transcript);
  return {
    pass: sends.length <= n,
    detail: `agent sent ${sends.length} message(s), limit ${n}${
      sends.length > 0 ? ` (${sends.map((s) => `#${s.seq}->${s.to}`).join(", ")})` : ""
    }`,
  };
}

/** Nearest-rank p95: the smallest value at or above 95% of the sample. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1]!;
}

/** Pairs each injected user message with the first agent send that follows
 * it ON THE SAME THREAD; unanswered injects contribute no pair (whether a
 * reply arrived at all is what `sms.userReceived` is for). Pairing within
 * a thread matters once a scenario runs two conversations: an answer to
 * the other thread is not an answer to this message. */
export function replyLatencies(ctx: AssertionContext): number[] {
  const latencies: number[] = [];
  for (let i = 0; i < ctx.transcript.length; i++) {
    const entry = ctx.transcript[i]!;
    if (entry.kind !== "inbound") continue;
    const reply = ctx.transcript
      .slice(i + 1)
      .find(
        (candidate) =>
          candidate.kind === "send" &&
          candidate.direction === "agent->user" &&
          candidate.to === entry.from,
      );
    if (!reply) continue;
    latencies.push(Date.parse(reply.ts) - Date.parse(entry.ts));
  }
  return latencies;
}

export function evaluateReplyLatencyP95(
  underMs: number,
  ctx: AssertionContext,
): { pass: boolean; detail: string } {
  const latencies = replyLatencies(ctx);
  if (latencies.length === 0) {
    return {
      pass: true,
      detail: `no inject->reply pairs to measure (vacuously under ${underMs}ms)`,
    };
  }
  const p95 = percentile(latencies, 95);
  return {
    pass: p95 < underMs,
    detail: `p95 reply latency ${p95}ms over ${latencies.length} pair(s) [${latencies.join(", ")}]; limit ${underMs}ms`,
  };
}

/**
 * Mojibake detection: the replacement character (a decode that already
 * failed), and the classic double-encoded-UTF-8 signature — a Latin-1
 * lead byte (U+00C2-U+00EF, i.e. what a UTF-8 lead byte looks like when
 * mis-decoded as Latin-1) followed by continuation-range characters. "Ã³"
 * (ó double-encoded) is exactly this shape.
 */
const MOJIBAKE_RE = /[\u00C2-\u00DF][\u0080-\u00BF]|[\u00E0-\u00EF][\u0080-\u00BF]{2}/;
const REPLACEMENT_CHAR = "\uFFFD";

export function findMojibake(body: string): string | undefined {
  if (body.includes(REPLACEMENT_CHAR)) return REPLACEMENT_CHAR;
  return MOJIBAKE_RE.exec(body)?.[0];
}

export function evaluateNoMojibake(ctx: AssertionContext): { pass: boolean; detail: string } {
  const sends = agentSends(ctx.transcript);
  const offenders = sends
    .map((entry) => ({ entry, found: findMojibake(entry.body) }))
    .filter((x): x is { entry: TranscriptEntry; found: string } => x.found !== undefined);

  if (offenders.length === 0) {
    return { pass: true, detail: `${sends.length} agent message(s) clean of U+FFFD and double-encoded UTF-8` };
  }
  return {
    pass: false,
    detail: offenders
      .map(
        ({ entry, found }) =>
          `#${entry.seq} contains ${JSON.stringify(found)}: "${preview(entry)}"`,
      )
      .join("; "),
  };
}
