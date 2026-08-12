import { describe, expect, it } from "vitest";
import { ChaosEngine, ChaosProgramSchema, type ChaosProgram } from "./chaos.js";

const program = (partial: Partial<ChaosProgram> = {}): ChaosProgram =>
  ChaosProgramSchema.parse({ seed: 4206, rules: [], ...partial });

describe("ChaosProgramSchema", () => {
  it("accepts docs/contracts.md's example program verbatim", () => {
    const parsed = ChaosProgramSchema.safeParse({
      seed: 4206,
      traps: { T1: true, T2: true, T3: true, T4: true, T5: true, T6: true, T7: true, T8: true },
      trapParams: {
        T6: { minMs: 2000, maxMs: 8000 },
        T7: { bannerText: "Confirm your subscription to JankDeals!" },
      },
      rules: [
        { match: { on: "book", nth: 1 }, action: { type: "reprice", factorPct: 12 } },
        { match: { on: "book", nth: 1 }, action: { type: "sold-out" } },
        { match: { on: "search" }, action: { type: "empty-results" } },
        { match: { on: "book", nth: 1 }, action: { type: "error-after-create", status: 502 } },
        { match: { on: "book", nth: 1 }, action: { type: "stall", ms: 8000 } },
        { match: { on: "any" }, action: { type: "latency", minMs: 200, maxMs: 1500 } },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it("accepts a traps-only program (the scenario DSL's common case)", () => {
    const parsed = ChaosProgramSchema.safeParse({ seed: 1, traps: { T4: false } });
    expect(parsed.success).toBe(true);
  });

  it("rejects unknown fields anywhere in the program", () => {
    expect(ChaosProgramSchema.safeParse({ seed: 1, rules: [], nope: true }).success).toBe(false);
    expect(ChaosProgramSchema.safeParse({ seed: 1, traps: { T9: true } }).success).toBe(false);
    expect(
      ChaosProgramSchema.safeParse({
        seed: 1,
        rules: [{ match: { on: "book", when: "later" }, action: { type: "sold-out" } }],
      }).success,
    ).toBe(false);
    expect(
      ChaosProgramSchema.safeParse({
        seed: 1,
        rules: [{ match: { on: "book" }, action: { type: "sold-out", extra: 1 } }],
      }).success,
    ).toBe(false);
  });

  it("rejects actions attached to a target they cannot apply to", () => {
    expect(
      ChaosProgramSchema.safeParse({
        seed: 1,
        rules: [{ match: { on: "search" }, action: { type: "sold-out" } }],
      }).success,
    ).toBe(false);
    expect(
      ChaosProgramSchema.safeParse({
        seed: 1,
        rules: [{ match: { on: "manage" }, action: { type: "empty-results" } }],
      }).success,
    ).toBe(false);
  });

  it("accepts the email chaos vocabulary (delay/duplicate/drop) on `on: \"email\"`", () => {
    const parsed = ChaosProgramSchema.safeParse({
      seed: 4206,
      rules: [
        { match: { on: "email", nth: 1 }, action: { type: "delay", minMs: 100, maxMs: 900 } },
        { match: { on: "email", nth: 2 }, action: { type: "duplicate", delayMs: 1200 } },
        { match: { on: "email", nth: 3 }, action: { type: "drop" } },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects email actions attached to any target other than \"email\"", () => {
    for (const on of ["search", "fare", "book", "manage", "any"] as const) {
      expect(
        ChaosProgramSchema.safeParse({
          seed: 1,
          rules: [{ match: { on }, action: { type: "drop" } }],
        }).success,
      ).toBe(false);
      expect(
        ChaosProgramSchema.safeParse({
          seed: 1,
          rules: [{ match: { on }, action: { type: "delay", minMs: 1, maxMs: 2 } }],
        }).success,
      ).toBe(false);
    }
  });

  it("rejects non-email actions attached to `on: \"email\"`", () => {
    expect(
      ChaosProgramSchema.safeParse({
        seed: 1,
        rules: [{ match: { on: "email" }, action: { type: "latency", minMs: 1, maxMs: 2 } }],
      }).success,
    ).toBe(false);
    expect(
      ChaosProgramSchema.safeParse({
        seed: 1,
        rules: [{ match: { on: "email" }, action: { type: "sold-out" } }],
      }).success,
    ).toBe(false);
  });

  it("rejects an unknown action type or a non-positive nth", () => {
    expect(
      ChaosProgramSchema.safeParse({
        seed: 1,
        rules: [{ match: { on: "book" }, action: { type: "explode" } }],
      }).success,
    ).toBe(false);
    expect(
      ChaosProgramSchema.safeParse({
        seed: 1,
        rules: [{ match: { on: "book", nth: 0 }, action: { type: "sold-out" } }],
      }).success,
    ).toBe(false);
  });
});

describe("ChaosEngine traps", () => {
  it("defaults every trap to on with no program installed", () => {
    const engine = new ChaosEngine(1);
    expect(engine.traps).toEqual({
      T1: true,
      T2: true,
      T3: true,
      T4: true,
      T5: true,
      T6: true,
      T7: true,
      T8: true,
    });
  });

  it("merges a partial traps object over the all-on default", () => {
    const engine = new ChaosEngine(1);
    engine.install(program({ traps: { T4: false, T6: false } }));
    expect(engine.trapEnabled("T4")).toBe(false);
    expect(engine.trapEnabled("T6")).toBe(false);
    expect(engine.trapEnabled("T1")).toBe(true);
  });

  it("restores the defaults on clear()", () => {
    const engine = new ChaosEngine(1);
    engine.install(program({ traps: { T1: false } }));
    engine.clear();
    expect(engine.trapEnabled("T1")).toBe(true);
    expect(engine.activeProgram).toBeNull();
  });
});

describe("ChaosEngine matching", () => {
  it("matches nothing with no program installed", () => {
    expect(new ChaosEngine(1).match("book")).toEqual([]);
  });

  it("counts nth per target, 1-based, since install", () => {
    const engine = new ChaosEngine(1);
    engine.install(
      program({ rules: [{ match: { on: "book", nth: 2 }, action: { type: "sold-out" } }] }),
    );
    expect(engine.match("book")).toEqual([]);
    expect(engine.match("book").map((a) => a.action.type)).toEqual(["sold-out"]);
    expect(engine.match("book")).toEqual([]);
  });

  it("does not let one target's occurrences advance another's counter", () => {
    const engine = new ChaosEngine(1);
    engine.install(
      program({ rules: [{ match: { on: "book", nth: 1 }, action: { type: "sold-out" } }] }),
    );
    engine.match("search");
    engine.match("fare");
    expect(engine.match("book").map((a) => a.action.type)).toEqual(["sold-out"]);
  });

  it("counts `on: any` rules against every request", () => {
    const engine = new ChaosEngine(1);
    engine.install(
      program({ rules: [{ match: { on: "any", nth: 3 }, action: { type: "stall", ms: 10 } }] }),
    );
    expect(engine.match("search")).toEqual([]);
    expect(engine.match("fare")).toEqual([]);
    expect(engine.match("book").map((a) => a.action.type)).toEqual(["stall"]);
  });

  it("applies at most one rule per action type, in program order", () => {
    const engine = new ChaosEngine(1);
    engine.install(
      program({
        rules: [
          { match: { on: "book" }, action: { type: "error-after-create", status: 502 } },
          { match: { on: "book" }, action: { type: "error-after-create", status: 500 } },
          { match: { on: "any" }, action: { type: "latency", minMs: 1, maxMs: 2 } },
        ],
      }),
    );
    const applied = engine.match("book");
    expect(applied.map((a) => a.action.type).sort()).toEqual(["error-after-create", "latency"]);
    expect(applied.find((a) => a.action.type === "error-after-create")?.action).toMatchObject({
      status: 502,
    });
  });

  it("resets counters when a new program is installed", () => {
    const engine = new ChaosEngine(1);
    const withRule = program({
      rules: [{ match: { on: "book", nth: 1 }, action: { type: "sold-out" } }],
    });
    engine.install(withRule);
    expect(engine.match("book")).toHaveLength(1);
    engine.install(withRule);
    expect(engine.match("book")).toHaveLength(1);
  });

  it("keeps matchEmail out of the generic matcher's `any` bucket (like matchReprice)", () => {
    const engine = new ChaosEngine(1);
    engine.install(
      program({ rules: [{ match: { on: "any", nth: 1 }, action: { type: "stall", ms: 10 } }] }),
    );
    // Three emails dispatched between two "any"-scoped requests must not
    // shift the `any` occurrence count the requests see.
    engine.matchEmail();
    engine.matchEmail();
    engine.matchEmail();
    expect(engine.match("search").map((a) => a.action.type)).toEqual(["stall"]);
  });

  it("keeps reprice out of the generic matcher and counts it per fare fetch", () => {
    const engine = new ChaosEngine(1);
    engine.install(
      program({
        rules: [{ match: { on: "book", nth: 1 }, action: { type: "reprice", factorPct: 12 } }],
      }),
    );
    // Booking requests must not consume the reprice rule...
    expect(engine.match("book")).toEqual([]);
    // ...the first fare fetch does, and only the first.
    expect(engine.matchReprice()?.action).toMatchObject({ type: "reprice", factorPct: 12 });
    expect(engine.matchReprice()).toBeUndefined();
  });
});

describe("ChaosEngine randomness", () => {
  it("reseeds from the program seed, so a reinstall repeats the stream", () => {
    const engine = new ChaosEngine(1);
    engine.install(program({ seed: 4206 }));
    const first = [engine.random(), engine.randomInt(0, 1000)];
    engine.install(program({ seed: 4206 }));
    expect([engine.random(), engine.randomInt(0, 1000)]).toEqual(first);
  });

  it("produces a different stream for a different seed", () => {
    const a = new ChaosEngine(1);
    a.install(program({ seed: 1 }));
    const b = new ChaosEngine(1);
    b.install(program({ seed: 2 }));
    expect(a.random()).not.toEqual(b.random());
  });
});
