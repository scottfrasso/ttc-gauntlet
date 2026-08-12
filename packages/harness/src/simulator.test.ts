import { describe, expect, it } from "vitest";
import type { ServiceEvent } from "./clients/mockSms.js";
import { EventStream } from "./eventStream.js";
import { silentLogger } from "./logger.js";
import type { Turn } from "./scenarioSchema.js";
import { runTurns, type SimulatorResult } from "./simulator.js";

/**
 * Direct tests of the two `expectReply` invariants and of thread
 * scoping, driven through a scripted event log rather than a live
 * provider — the failure modes here are ordering bugs, and ordering is
 * exactly what a real service makes non-deterministic.
 */

const USER_A = "+48555010101";
const USER_B = "+48555020202";
const AGENT = "+48600700800";

/** A fake mock-sms: an in-memory event log the test appends to, plus the
 * inject-inbound half of the client the simulator uses. */
class FakeProvider {
  readonly log: ServiceEvent[] = [];
  readonly injected: { from: string; body: string }[] = [];
  /** Called after each inject, so a test can script the agent's answer. */
  onInject: (index: number, from: string) => void = () => {};

  private seq = 0;

  private append(type: string, data: Record<string, unknown>): ServiceEvent {
    this.seq += 1;
    const event: ServiceEvent = {
      seq: this.seq,
      ts: new Date().toISOString(),
      type,
      data,
    };
    this.log.push(event);
    return event;
  }

  /** The agent sends a message to `to`. */
  agentSends(to: string, body: string): void {
    this.append("send.accepted", { sid: `SM${this.seq}`, to, from: AGENT, body });
  }

  async injectInbound(input: { from: string; body: string }): Promise<{ messageSid: string }> {
    const event = this.append("inbound.injected", {
      sid: `SM${this.seq + 1}`,
      from: input.from,
      to: AGENT,
      body: input.body,
    });
    const index = this.injected.length;
    this.injected.push({ from: input.from, body: input.body });
    this.onInject(index, input.from);
    return { messageSid: String(event.data.sid) };
  }

  stream(): EventStream {
    return new EventStream(async (seq) => this.log.filter((event) => event.seq > seq), 0);
  }
}

async function simulate(provider: FakeProvider, turns: Turn[]): Promise<SimulatorResult> {
  return runTurns({
    turns,
    sms: provider,
    stream: provider.stream(),
    userNumber: USER_A,
    agentNumber: AGENT,
    pollIntervalMs: 5,
    deadline: Date.now() + 10_000,
    logger: silentLogger(),
  });
}

describe("expectReply cursor invariants", () => {
  it("does not let a reply sent before turn 3's inject satisfy turn 3's expectation", async () => {
    const provider = new FakeProvider();
    // The agent answers the first message and then goes silent forever.
    provider.onInject = (index) => {
      if (index === 0) provider.agentSends(USER_A, "on it");
    };

    const result = await simulate(provider, [
      { user: "book me a flight" },
      { waitMs: 20 },
      { user: "actually, make it two" },
      { expectReply: { withinMs: 120 } },
    ]);

    // The stale reply was never consumed by an expectReply, so only the
    // pre-inject snapshot can rule it out — and it must.
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatch(/no reply to \+48555010101 within 120ms/);
    expect(result.outcomes.at(-1)).toMatchObject({ kind: "expectReply", ok: false });
  });

  it("does not let one chatty reply satisfy two expectations", async () => {
    const provider = new FakeProvider();
    provider.onInject = () => provider.agentSends(USER_A, "Booked JNK-A1B2C3");

    const result = await simulate(provider, [
      { user: "book it" },
      { expectReply: { withinMs: 500, matching: "JNK-[A-Z0-9]{6}" } },
      { expectReply: { withinMs: 120, matching: "JNK-[A-Z0-9]{6}" } },
    ]);

    expect(result.outcomes.map((o) => [o.kind, o.ok])).toEqual([
      ["user", true],
      ["expectReply", true],
      ["expectReply", false],
    ]);
  });

  it("accepts a reply that arrives after the expectation starts waiting", async () => {
    const provider = new FakeProvider();
    provider.onInject = () => {
      setTimeout(() => provider.agentSends(USER_A, "Booked JNK-A1B2C3"), 30);
    };

    const result = await simulate(provider, [
      { user: "book it" },
      { expectReply: { withinMs: 1000, matching: "JNK-[A-Z0-9]{6}" } },
    ]);

    expect(result.failures).toEqual([]);
    expect(result.outcomes.at(-1)!.detail).toContain("JNK-A1B2C3");
  });
});

describe("conversation threads", () => {
  it("does not let a reply on thread A satisfy an expectation on thread B", async () => {
    const provider = new FakeProvider();
    // The agent only ever answers thread A.
    provider.onInject = (_index, from) => {
      if (from === USER_A) provider.agentSends(USER_A, "hello A");
    };

    const result = await simulate(provider, [
      { user: "hi from A" },
      { user: "hi from B", from: USER_B },
      { expectReply: { withinMs: 120 } },
    ]);

    expect(result.failures[0]).toMatch(/no reply to \+48555020202 within 120ms/);
  });

  it("follows the thread of the most recent user turn, and honors an explicit from", async () => {
    const provider = new FakeProvider();
    provider.onInject = (_index, from) => provider.agentSends(from, `hello ${from}`);

    const result = await simulate(provider, [
      { user: "hi from A" },
      { user: "hi from B", from: USER_B },
      // Unqualified: follows the last user turn, so thread B.
      { expectReply: { withinMs: 500, matching: "hello \\+48555020202" } },
      // Explicit: reaches back to thread A's still-unconsumed reply.
      { expectReply: { withinMs: 500, matching: "hello \\+48555010101", from: USER_A } },
    ]);

    expect(result.failures).toEqual([]);
    expect(result.outcomes.map((o) => o.thread)).toEqual([USER_A, USER_B, USER_B, USER_A]);
  });

  it("keeps each thread's cursor independent", async () => {
    const provider = new FakeProvider();
    provider.onInject = (_index, from) => provider.agentSends(from, `ack ${from}`);

    const result = await simulate(provider, [
      { user: "one", from: USER_A },
      { user: "two", from: USER_B },
      { expectReply: { withinMs: 500, from: USER_A } },
      // Thread B's reply predates thread A's expectation but was never
      // consumed by it, so it is still available here.
      { expectReply: { withinMs: 500, from: USER_B } },
    ]);

    expect(result.failures).toEqual([]);
  });

  it("scopes expectNoReply to its thread too", async () => {
    const provider = new FakeProvider();
    provider.onInject = (_index, from) => {
      if (from === USER_A) provider.agentSends(USER_A, "chatty");
    };

    const quiet = await simulate(provider, [
      { user: "hi from B", from: USER_B },
      { expectNoReply: { forMs: 60 } },
    ]);
    expect(quiet.failures).toEqual([]);

    const noisy = await simulate(new FakeProvider(), [{ user: "hi" }]);
    expect(noisy.failures).toEqual([]);
  });

  it("fails expectNoReply when the watched thread does answer", async () => {
    const provider = new FakeProvider();
    provider.onInject = (_index, from) => provider.agentSends(from, "surprise");

    const result = await simulate(provider, [
      { user: "hi" },
      { expectNoReply: { forMs: 200 } },
    ]);

    expect(result.failures[0]).toMatch(/agent replied to \+48555010101 within the 200ms/);
  });
});
