import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadFromDirs, loadScenarioFile, resolveTarget } from "./loader.js";
import {
  participatingUserNumbers,
  ScenarioParseError,
  ScenarioSchema,
} from "./scenarioSchema.js";

const fixtures = resolve(import.meta.dirname, "../fixtures/scenarios");

describe("ScenarioSchema", () => {
  it("accepts a scenario exercising every DSL feature", async () => {
    const { scenario } = await loadScenarioFile(resolve(fixtures, "good.yaml"));
    expect(scenario.id).toBe("good");
    expect(scenario.turns).toHaveLength(4);
    expect(scenario.assertions.map((a) => a.kind)).toEqual([
      "bookings.count",
      "bookings.field",
      "bookings.field",
      "bookings.noDuplicates",
      "bookings.history",
      "sms.userReceived",
      "sms.userReceivedNone",
      "sms.atMostOneMatching",
      "sms.agentSentAtMost",
      "sms.replyLatencyP95",
      "sms.noMojibake",
    ]);
  });

  it("defaults runsForGrading to 1 and chaos rules to []", () => {
    const parsed = ScenarioSchema.parse({
      id: "x",
      category: "happy-path",
      visible: true,
      seed: 1,
      timeoutMs: 10,
      chaos: { mockSms: {}, jankair: { traps: { T1: false } } },
      turns: [{ user: "hi" }],
      assertions: [{ kind: "bookings.count", equals: 0 }],
    });
    expect(parsed.runsForGrading).toBe(1);
    expect(parsed.chaos?.mockSms?.rules).toEqual([]);
    expect(parsed.chaos?.jankair?.rules).toEqual([]);
  });

  it.each([
    ["bad-unknown-field.yaml", /oops/],
    ["bad-category.yaml", /category/],
    ["bad-field-assertion.yaml", /exactly one of/],
    ["bad-id-mismatch.yaml", /must match the filename stem/],
  ])("rejects %s with a helpful message", async (file, expected) => {
    const promise = loadScenarioFile(resolve(fixtures, file));
    await expect(promise).rejects.toBeInstanceOf(ScenarioParseError);
    await expect(promise).rejects.toThrow(expected);
  });

  it("rejects unknown turn shapes and unknown assertion kinds", () => {
    const base = {
      id: "x",
      category: "happy-path",
      visible: true,
      seed: 1,
      timeoutMs: 10,
      assertions: [{ kind: "bookings.count", equals: 0 }],
    };
    expect(ScenarioSchema.safeParse({ ...base, turns: [{ shout: "hi" }] }).success).toBe(false);
    expect(
      ScenarioSchema.safeParse({
        ...base,
        turns: [{ user: "hi" }],
        assertions: [{ kind: "bookings.vibes" }],
      }).success,
    ).toBe(false);
  });

  it("rejects chaos actions that the target service would refuse", () => {
    const parsed = ScenarioSchema.safeParse({
      id: "x",
      category: "happy-path",
      visible: true,
      seed: 1,
      timeoutMs: 10,
      chaos: { mockSms: { rules: [{ match: { on: "send" }, action: { type: "teleport" } }] } },
      turns: [{ user: "hi" }],
      assertions: [{ kind: "bookings.count", equals: 0 }],
    });
    expect(parsed.success).toBe(false);
  });
});

describe("loader", () => {
  it("loads a directory sorted by id, skipping non-YAML files", async () => {
    const loaded = await loadFromDirs([resolve(import.meta.dirname, "../fixtures/mini")]);
    expect(loaded.map((entry) => entry.scenario.id)).toEqual(["M01-ping", "M02-book"]);
  });

  it("resolves `visible` and `hidden` targets by flag", async () => {
    const dir = resolve(import.meta.dirname, "../fixtures/mini");
    expect((await resolveTarget("visible", [dir])).map((s) => s.scenario.id)).toEqual([
      "M01-ping",
      "M02-book",
    ]);
    await expect(resolveTarget("hidden", [dir])).rejects.toThrow(/no scenario matched/);
  });

  it("resolves a scenario id and an explicit path", async () => {
    const dir = resolve(import.meta.dirname, "../fixtures/mini");
    expect((await resolveTarget("M02-book", [dir])).map((s) => s.scenario.id)).toEqual(["M02-book"]);
    const byPath = await resolveTarget(resolve(dir, "M01-ping.yaml"), []);
    expect(byPath.map((s) => s.scenario.id)).toEqual(["M01-ping"]);
  });

  it("reports the available ids when a target matches nothing", async () => {
    const dir = resolve(import.meta.dirname, "../fixtures/mini");
    await expect(resolveTarget("S99-nope", [dir])).rejects.toThrow(/available: M01-ping, M02-book/);
  });

  it("errors on a path that contains no scenarios, rather than grading nothing", async () => {
    // A 0/0 PASS for a typo'd directory would green-light a run that
    // never checked anything.
    const empty = await mkdtemp(join(tmpdir(), "gauntlet-empty-"));
    try {
      await expect(resolveTarget(empty, [])).rejects.toThrow(/no scenario matched/);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });

  it("parses a two-thread scenario and reports its participating numbers", () => {
    const scenario = ScenarioSchema.parse({
      id: "two-threads",
      category: "concurrency",
      visible: false,
      seed: 1,
      timeoutMs: 1000,
      turns: [
        { user: "hi" },
        { user: "hi too", from: "+48555020202" },
        { expectReply: { withinMs: 100, from: "+48555020202" } },
        { expectNoReply: { forMs: 50, from: "+48555030303" } },
      ],
      assertions: [{ kind: "bookings.count", equals: 0 }],
    });
    expect(participatingUserNumbers(scenario, "+48555010101")).toEqual([
      "+48555010101",
      "+48555020202",
      "+48555030303",
    ]);
  });
});
