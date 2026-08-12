import { describe, expect, it } from "vitest";
import type { ServiceEvent } from "./clients/mockSms.js";
import {
  agentSends,
  buildTranscript,
  renderTranscriptMarkdown,
  userReceived,
} from "./transcript.js";

const USER = "+48555010101";
const AGENT = "+48600700800";

function event(seq: number, type: string, data: Record<string, unknown>): ServiceEvent {
  return { seq, ts: `2026-08-11T09:00:0${seq}.000Z`, type, data };
}

const EVENTS: ServiceEvent[] = [
  event(1, "chaos.program.installed", { seed: 4201, ruleCount: 0 }),
  event(2, "inbound.injected", { sid: "SM1", from: USER, to: AGENT, body: "book me a flight" }),
  event(3, "webhook.attempt", { kind: "inbound-webhook", attempt: 1, ok: true }),
  event(4, "send.rejected", { to: USER, from: AGENT, status: 429 }),
  event(5, "send.accepted", { sid: "SM2", to: USER, from: AGENT, body: "Booked JNK-A1B2C3" }),
  event(6, "message.status", { sid: "SM2", status: "sent" }),
  event(7, "send.accepted", { sid: "SM3", to: "+48999000111", from: AGENT, body: "oops" }),
];

describe("buildTranscript", () => {
  it("keeps only message events, in log order", () => {
    const transcript = buildTranscript(EVENTS, [USER]);
    expect(transcript.map((e) => [e.seq, e.kind, e.direction])).toEqual([
      [2, "inbound", "user->agent"],
      [4, "send-rejected", "agent->user"],
      [5, "send", "agent->user"],
      [7, "send", "agent->other"],
    ]);
  });

  it("carries bodies and sids through for the assertions to read", () => {
    const [inbound, , accepted] = buildTranscript(EVENTS, [USER]);
    expect(inbound).toMatchObject({ body: "book me a flight", sid: "SM1", from: USER });
    expect(accepted).toMatchObject({ body: "Booked JNK-A1B2C3", sid: "SM2", to: USER });
  });

  it("records the HTTP status of a rejected send", () => {
    const rejected = buildTranscript(EVENTS, [USER]).find((e) => e.kind === "send-rejected");
    expect(rejected).toMatchObject({ status: 429, body: "" });
  });

  it("separates what the user received from what the agent sent", () => {
    const transcript = buildTranscript(EVENTS, [USER]);
    expect(userReceived(transcript).map((e) => e.seq)).toEqual([5]);
    expect(agentSends(transcript).map((e) => e.seq)).toEqual([5, 7]);
  });

  it("returns nothing for a log with no messages", () => {
    expect(buildTranscript([event(1, "reset", {})], [USER])).toEqual([]);
  });
});

describe("renderTranscriptMarkdown", () => {
  it("renders a readable, chronological exchange", () => {
    const markdown = renderTranscriptMarkdown(buildTranscript(EVENTS, [USER]), {
      scenarioId: "S01-happy-path",
      run: 1,
      userNumbers: [USER],
    });
    expect(markdown).toContain("# Transcript — S01-happy-path run 1");
    expect(markdown).toContain("**USER:** book me a flight");
    expect(markdown).toContain("**AGENT:** Booked JNK-A1B2C3");
    expect(markdown).toContain("send rejected by provider, HTTP 429");
    expect(markdown).toContain("**AGENT->+48999000111:** oops");
  });

  it("says so plainly when nothing was exchanged", () => {
    const markdown = renderTranscriptMarkdown([], {
      scenarioId: "S09",
      run: 2,
      userNumbers: [USER],
    });
    expect(markdown).toContain("_No messages were exchanged._");
  });
});
