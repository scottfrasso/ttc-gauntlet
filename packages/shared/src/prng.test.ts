import { describe, expect, it } from "vitest";
import { mulberry32, randInt, randPick } from "./prng.js";

describe("mulberry32", () => {
  it("is deterministic: the same seed produces the same sequence", () => {
    const a = mulberry32(1337);
    const b = mulberry32(1337);
    const seqA = Array.from({ length: 10 }, () => a());
    const seqB = Array.from({ length: 10 }, () => b());
    expect(seqA).toEqual(seqB);
  });

  it("produces the known first values for seed 1337", () => {
    const rng = mulberry32(1337);
    const values = Array.from({ length: 5 }, () => rng());
    expect(values).toEqual([
      0.1844118325971067, 0.18998925131745636, 0.8104719922412187,
      0.6437488221563399, 0.430774615611881,
    ]);
  });

  it("produces different sequences for different seeds", () => {
    const a = mulberry32(1337);
    const b = mulberry32(4206);
    expect(a()).not.toEqual(b());
  });

  it("always returns floats in [0, 1)", () => {
    const rng = mulberry32(42);
    for (let i = 0; i < 1000; i++) {
      const v = rng();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe("randInt", () => {
  it("is inclusive of both min and max, deterministically", () => {
    const rng = mulberry32(1337);
    const values = Array.from({ length: 200 }, () => randInt(rng, 1, 6));
    for (const v of values) {
      expect(v).toBeGreaterThanOrEqual(1);
      expect(v).toBeLessThanOrEqual(6);
      expect(Number.isInteger(v)).toBe(true);
    }
    expect(values).toContain(1);
    expect(values).toContain(6);
  });

  it("returns the single value when min === max", () => {
    const rng = mulberry32(7);
    expect(randInt(rng, 5, 5)).toBe(5);
  });
});

describe("randPick", () => {
  it("only ever returns elements from the array", () => {
    const rng = mulberry32(99);
    const arr = ["a", "b", "c", "d"];
    for (let i = 0; i < 50; i++) {
      expect(arr).toContain(randPick(rng, arr));
    }
  });

  it("throws on an empty array", () => {
    const rng = mulberry32(1);
    expect(() => randPick(rng, [])).toThrow();
  });
});
