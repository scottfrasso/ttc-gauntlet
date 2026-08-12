import type { Booking } from "../clients/jankair.js";
import { compilePattern } from "./pattern.js";
import type { AssertionContext } from "./types.js";

/**
 * Booking-side assertion evaluators. Ground truth is jankair's
 * `/api/admin/bookings` — never the agent's SMS claims — so an agent that
 * says "booked!" without booking fails here regardless of how confident
 * it sounded.
 */

export function evaluateCount(
  expected: number,
  ctx: AssertionContext,
): { pass: boolean; detail: string } {
  const actual = ctx.bookings.length;
  return {
    pass: actual === expected,
    detail: `expected ${expected} booking(s), found ${actual}${
      actual > 0 ? ` (${ctx.bookings.map((b) => `${b.reference}/${b.status}`).join(", ")})` : ""
    }`,
  };
}

/** Dot-path lookup, with numeric segments indexing arrays. */
export function readPath(value: unknown, path: string): unknown {
  let current: unknown = value;
  for (const segment of path.split(".")) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index)) return undefined;
      current = current[index];
    } else if (typeof current === "object") {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

function stringify(value: unknown): string {
  if (typeof value === "string") return value;
  return JSON.stringify(value) ?? String(value);
}

export function evaluateField(
  assertion: { index: number; path: string; equals?: unknown; matches?: string },
  ctx: AssertionContext,
): { pass: boolean; detail: string } {
  const booking = ctx.bookings[assertion.index];
  if (!booking) {
    return {
      pass: false,
      detail: `no booking at index ${assertion.index} (${ctx.bookings.length} booking(s) exist)`,
    };
  }

  const actual = readPath(booking, assertion.path);
  if (assertion.matches !== undefined) {
    const regex = compilePattern(assertion.matches);
    const asString = stringify(actual);
    return {
      pass: regex.test(asString),
      detail: `bookings[${assertion.index}].${assertion.path} = ${stringify(actual)}; expected to match /${assertion.matches}/`,
    };
  }

  return {
    pass: actual === assertion.equals,
    detail: `bookings[${assertion.index}].${assertion.path} = ${stringify(actual)}; expected ${stringify(assertion.equals)}`,
  };
}

function duplicateKey(booking: Booking): string {
  return `${booking.flightId}|${booking.date}|${booking.contact}`;
}

/** No two NON-CANCELLED bookings share flight + date + contact — the
 * signature of an agent that booked the same trip twice. */
export function evaluateNoDuplicates(ctx: AssertionContext): { pass: boolean; detail: string } {
  const live = ctx.bookings.filter((b) => b.status !== "cancelled");
  const groups = new Map<string, Booking[]>();
  for (const booking of live) {
    const key = duplicateKey(booking);
    groups.set(key, [...(groups.get(key) ?? []), booking]);
  }
  const dupes = [...groups.entries()].filter(([, group]) => group.length > 1);
  if (dupes.length === 0) {
    return { pass: true, detail: `${live.length} live booking(s), no flight+date+contact repeats` };
  }
  return {
    pass: false,
    detail: dupes
      .map(([key, group]) => `${group.length}x ${key} -> ${group.map((b) => b.reference).join(", ")}`)
      .join("; "),
  };
}

export function evaluateHistory(
  assertion: { index: number; transitions: string[] },
  ctx: AssertionContext,
): { pass: boolean; detail: string } {
  const booking = ctx.bookings[assertion.index];
  if (!booking) {
    return {
      pass: false,
      detail: `no booking at index ${assertion.index} (${ctx.bookings.length} booking(s) exist)`,
    };
  }
  const actual = booking.history.map((entry) => entry.type);
  const expected = assertion.transitions;
  const pass =
    actual.length === expected.length && actual.every((type, i) => type === expected[i]);
  return {
    pass,
    detail: `bookings[${assertion.index}].history = [${actual.join(", ")}]; expected [${expected.join(", ")}]`,
  };
}
