/**
 * mulberry32 — the canonical deterministic PRNG used across Gauntlet
 * services. Same seed always produces the same sequence of floats in
 * [0, 1), which is what makes chaos programs and scenario replays
 * reproducible.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function rng(): number {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random integer in [min, max], inclusive on both ends. */
export function randInt(rng: () => number, min: number, max: number): number {
  return Math.floor(rng() * (max - min + 1)) + min;
}

/** Random element from a non-empty array. */
export function randPick<T>(rng: () => number, arr: readonly T[]): T {
  if (arr.length === 0) {
    throw new Error("randPick: array must not be empty");
  }
  return arr[randInt(rng, 0, arr.length - 1)] as T;
}
