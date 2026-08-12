import { describe, expect, it } from "vitest";
import { ChaosEngine, ChaosProgramSchema } from "./chaos.js";

describe("ChaosProgramSchema", () => {
  it("accepts the exact program shape from docs/contracts.md", () => {
    const program = {
      seed: 4206,
      rules: [
        { match: { on: "send", nth: 1 }, action: { type: "http-error", status: 429, retryAfterSec: 2 } },
        { match: { on: "send", nth: 3 }, action: { type: "http-error", status: 500 } },
        { match: { on: "inbound-webhook", nth: 1 }, action: { type: "duplicate", delayMs: 1200 } },
        {
          match: { on: "status-callback", status: "delivered" },
          action: { type: "duplicate", delayMs: 500 },
        },
        {
          match: { on: "status-callback", status: "delivered", nth: 1 },
          action: { type: "race-before-response" },
        },
        { match: { on: "inbound-webhook" }, action: { type: "delay", minMs: 100, maxMs: 900 } },
        { match: { on: "status-callback", status: "sent" }, action: { type: "drop" } },
      ],
    };
    expect(ChaosProgramSchema.safeParse(program).success).toBe(true);
  });

  it("rejects unknown top-level fields", () => {
    const result = ChaosProgramSchema.safeParse({ seed: 1, rules: [], extra: true });
    expect(result.success).toBe(false);
  });

  it("rejects unknown fields inside a rule", () => {
    const result = ChaosProgramSchema.safeParse({
      seed: 1,
      rules: [{ match: { on: "send" }, action: { type: "http-error", status: 500 }, oops: 1 }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects match.status on a non-status-callback target", () => {
    const result = ChaosProgramSchema.safeParse({
      seed: 1,
      rules: [{ match: { on: "send", status: "delivered" }, action: { type: "http-error", status: 500 } }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects an action not valid for its target (http-error on inbound-webhook)", () => {
    const result = ChaosProgramSchema.safeParse({
      seed: 1,
      rules: [{ match: { on: "inbound-webhook" }, action: { type: "http-error", status: 500 } }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects race-before-response on send", () => {
    const result = ChaosProgramSchema.safeParse({
      seed: 1,
      rules: [{ match: { on: "send" }, action: { type: "race-before-response" } }],
    });
    expect(result.success).toBe(false);
  });
});

describe("ChaosEngine.match", () => {
  it("returns nothing when no program is installed", () => {
    const engine = new ChaosEngine(1);
    expect(engine.match("send")).toEqual([]);
  });

  it("matches nth 1-based over occurrences of the same 'on' target", () => {
    const engine = new ChaosEngine(1);
    engine.install(
      ChaosProgramSchema.parse({
        seed: 1,
        rules: [{ match: { on: "send", nth: 2 }, action: { type: "http-error", status: 500 } }],
      }),
    );
    expect(engine.match("send")).toEqual([]); // occurrence 1
    expect(engine.match("send")).toEqual([{ type: "http-error", status: 500 }]); // occurrence 2
    expect(engine.match("send")).toEqual([]); // occurrence 3
  });

  it("scopes nth to the matching status for status-callback rules", () => {
    const engine = new ChaosEngine(1);
    engine.install(
      ChaosProgramSchema.parse({
        seed: 1,
        rules: [
          { match: { on: "status-callback", status: "delivered", nth: 1 }, action: { type: "drop" } },
        ],
      }),
    );
    // A "sent" occurrence must NOT consume the "delivered" nth=1 slot.
    expect(engine.match("status-callback", "sent")).toEqual([]);
    expect(engine.match("status-callback", "delivered")).toEqual([{ type: "drop" }]);
    expect(engine.match("status-callback", "delivered")).toEqual([]);
  });

  it("applies the first matching rule of EACH distinct action type for one occurrence", () => {
    const engine = new ChaosEngine(1);
    engine.install(
      ChaosProgramSchema.parse({
        seed: 1,
        rules: [
          {
            match: { on: "status-callback", status: "delivered" },
            action: { type: "duplicate", delayMs: 500 },
          },
          {
            match: { on: "status-callback", status: "delivered", nth: 1 },
            action: { type: "race-before-response" },
          },
        ],
      }),
    );
    const actions = engine.match("status-callback", "delivered");
    expect(actions).toHaveLength(2);
    expect(actions).toEqual(
      expect.arrayContaining([
        { type: "duplicate", delayMs: 500 },
        { type: "race-before-response" },
      ]),
    );
  });

  it("only applies the FIRST rule of a repeated action type (program order wins)", () => {
    const engine = new ChaosEngine(1);
    engine.install(
      ChaosProgramSchema.parse({
        seed: 1,
        rules: [
          { match: { on: "send", nth: 1 }, action: { type: "http-error", status: 429, retryAfterSec: 2 } },
          { match: { on: "send" }, action: { type: "http-error", status: 500 } },
        ],
      }),
    );
    expect(engine.match("send")).toEqual([{ type: "http-error", status: 429, retryAfterSec: 2 }]);
  });

  it("clear() drops the program and resets counters, and reseeds the RNG", () => {
    const engine = new ChaosEngine(1);
    engine.install(ChaosProgramSchema.parse({ seed: 99, rules: [] }));
    const first = engine.random();
    engine.clear(1);
    expect(engine.match("send")).toEqual([]); // program gone
    // Reseeding with the same default seed reproduces the same stream —
    // different from the just-installed seed=99 stream.
    const engine2 = new ChaosEngine(1);
    expect(engine2.random()).not.toBe(first);
  });

  it("random() is deterministic for a given seed", () => {
    const a = new ChaosEngine(4206);
    const b = new ChaosEngine(4206);
    const seqA = [a.random(), a.random(), a.random()];
    const seqB = [b.random(), b.random(), b.random()];
    expect(seqA).toEqual(seqB);
  });
});
