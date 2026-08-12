import type { ServiceEvent } from "./clients/mockSms.js";

/**
 * Message transcript reconstruction from the mock-sms event log.
 *
 * The harness never asks mock-sms for its message list: the event log is
 * the append-only record of what actually happened, in order, and it is
 * the same artifact a grader reads. Here, "the user received X" means an
 * `send.accepted` event addressed `To` the
 * simulated user's number after the scenario's cursor — an accepted send
 * is the moment the provider took ownership of the message.
 *
 * `send.rejected` (chaos http-error) carries no body; it is still kept in
 * the transcript because "the agent tried to send and was 429'd" is
 * exactly the evidence a provider-failure scenario is about.
 *
 * A scenario may run several conversation threads, so "the user" is a
 * SET of numbers (see `participatingUserNumbers`). A send addressed to
 * any of them is a message to the user; anything else is the agent
 * texting a stranger, which is worth seeing in the transcript.
 */

export type TranscriptDirection = "user->agent" | "agent->user" | "agent->other";

export interface TranscriptEntry {
  seq: number;
  ts: string;
  direction: TranscriptDirection;
  /** `inbound` = injected user SMS, `send` = accepted agent send,
   * `send-rejected` = agent send refused by the provider. */
  kind: "inbound" | "send" | "send-rejected";
  from: string;
  to: string;
  body: string;
  /** The participating user number this message belongs to, when it
   * belongs to one — the `from` of an inbound, the `to` of a send. */
  thread?: string;
  sid?: string;
  /** HTTP status the provider answered with, for `send-rejected`. */
  status?: number;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function buildTranscript(
  events: ServiceEvent[],
  userNumbers: readonly string[],
): TranscriptEntry[] {
  const participants = new Set(userNumbers);
  const entries: TranscriptEntry[] = [];

  for (const event of events) {
    const data = event.data ?? {};
    if (event.type === "inbound.injected") {
      const from = str(data.from);
      entries.push({
        seq: event.seq,
        ts: event.ts,
        direction: "user->agent",
        kind: "inbound",
        from,
        to: str(data.to),
        body: str(data.body),
        ...(participants.has(from) ? { thread: from } : {}),
        sid: str(data.sid) || undefined,
      });
    } else if (event.type === "send.accepted" || event.type === "send.rejected") {
      const to = str(data.to);
      const toUser = participants.has(to);
      entries.push({
        seq: event.seq,
        ts: event.ts,
        direction: toUser ? "agent->user" : "agent->other",
        kind: event.type === "send.accepted" ? "send" : "send-rejected",
        from: str(data.from),
        to,
        body: event.type === "send.accepted" ? str(data.body) : "",
        ...(toUser ? { thread: to } : {}),
        ...(event.type === "send.accepted"
          ? { sid: str(data.sid) || undefined }
          : { status: typeof data.status === "number" ? data.status : undefined }),
      });
    }
  }

  return entries;
}

/** Messages the user actually received, in order. */
export function userReceived(entries: TranscriptEntry[]): TranscriptEntry[] {
  return entries.filter((e) => e.kind === "send" && e.direction === "agent->user");
}

/** Every message the agent successfully handed to the provider. */
export function agentSends(entries: TranscriptEntry[]): TranscriptEntry[] {
  return entries.filter((e) => e.kind === "send");
}

export function renderTranscriptMarkdown(
  entries: TranscriptEntry[],
  header: { scenarioId: string; run: number; userNumbers: readonly string[] },
): string {
  // With one thread the numbers are noise; with two they are the story.
  const multi = header.userNumbers.length > 1;
  const lines = [
    `# Transcript — ${header.scenarioId} run ${header.run}`,
    "",
    `Simulated user${multi ? "s" : ""}: ${header.userNumbers.map((n) => `\`${n}\``).join(", ")}`,
    "",
  ];

  if (entries.length === 0) {
    lines.push("_No messages were exchanged._");
    return `${lines.join("\n")}\n`;
  }

  for (const entry of entries) {
    const suffix = multi && entry.thread ? `(${entry.thread})` : "";
    const who =
      entry.direction === "user->agent"
        ? `USER${suffix}`
        : entry.direction === "agent->user"
          ? `AGENT${suffix}`
          : `AGENT->${entry.to}`;
    if (entry.kind === "send-rejected") {
      lines.push(`- \`${entry.ts}\` **${who}** _(send rejected by provider, HTTP ${entry.status ?? "?"})_`);
      continue;
    }
    lines.push(`- \`${entry.ts}\` **${who}:** ${entry.body.replace(/\n/g, " ⏎ ")}`);
  }

  return `${lines.join("\n")}\n`;
}
