import { describe, expect, it } from "vitest";
import { GRID_CELLS, addMonths, monthGrid, monthLabel, monthOf, parseIsoDate } from "./calendar.js";

/** The one piece of frontend logic worth unit-testing: the month math
 * the T3 picker's fixed 42-cell grid is built from. */

describe("addMonths", () => {
  it("rolls across year boundaries in both directions", () => {
    expect(addMonths({ year: 2026, month: 11 }, 1)).toEqual({ year: 2027, month: 0 });
    expect(addMonths({ year: 2026, month: 0 }, -1)).toEqual({ year: 2025, month: 11 });
    expect(addMonths({ year: 2026, month: 5 }, 12)).toEqual({ year: 2027, month: 5 });
    expect(addMonths({ year: 2026, month: 5 }, -18)).toEqual({ year: 2024, month: 11 });
  });
});

describe("monthOf", () => {
  it("derives the view from a selected date", () => {
    expect(monthOf("2026-08-14")).toEqual({ year: 2026, month: 7 });
  });

  it("falls back for empty or malformed input", () => {
    const fallback = new Date("2026-01-15T00:00:00.000Z");
    expect(monthOf(undefined, fallback)).toEqual({ year: 2026, month: 0 });
    expect(monthOf("not-a-date", fallback)).toEqual({ year: 2026, month: 0 });
  });
});

describe("monthGrid", () => {
  it("always returns 42 cells starting on a Monday", () => {
    for (let month = 0; month < 12; month++) {
      const cells = monthGrid({ year: 2026, month });
      expect(cells).toHaveLength(GRID_CELLS);
      expect(parseIsoDate(cells[0]!.iso)!.getUTCDay()).toBe(1);
    }
  });

  it("pads with the neighbouring months' days, marked out of month", () => {
    // 2026-08-01 is a Saturday, so the grid opens on Monday 2026-07-27.
    const cells = monthGrid({ year: 2026, month: 7 });
    expect(cells[0]).toEqual({ iso: "2026-07-27", dayOfMonth: 27, inMonth: false });
    expect(cells[5]).toEqual({ iso: "2026-08-01", dayOfMonth: 1, inMonth: true });
    expect(cells.filter((c) => c.inMonth)).toHaveLength(31);
    expect(cells.at(-1)!.inMonth).toBe(false);
  });

  it("runs consecutive days with no gaps or repeats", () => {
    const cells = monthGrid({ year: 2027, month: 1 });
    const days = cells.map((c) => parseIsoDate(c.iso)!.getTime());
    for (let i = 1; i < days.length; i++) {
      expect(days[i]! - days[i - 1]!).toBe(24 * 60 * 60 * 1000);
    }
  });
});

describe("monthLabel", () => {
  it("names the month and year", () => {
    expect(monthLabel({ year: 2026, month: 7 })).toBe("August 2026");
  });
});
