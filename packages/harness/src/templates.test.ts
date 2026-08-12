import { describe, expect, it } from "vitest";
import { humanDate, isoDate, resolveSpec, TemplateError, TemplateResolver } from "./templates.js";

/** A fixed Tuesday, so weekday arithmetic has a known answer. */
const TUESDAY = new Date(2026, 7, 11, 14, 30); // 2026-08-11

describe("resolveSpec", () => {
  it("resolves day offsets in both directions", () => {
    expect(isoDate(resolveSpec("+14d", TUESDAY))).toBe("2026-08-25");
    expect(isoDate(resolveSpec("21d", TUESDAY))).toBe("2026-09-01");
    expect(isoDate(resolveSpec("-1d", TUESDAY))).toBe("2026-08-10");
    expect(isoDate(resolveSpec("+0d", TUESDAY))).toBe("2026-08-11");
  });

  it("resolves next-<weekday> strictly after today", () => {
    expect(isoDate(resolveSpec("next-friday", TUESDAY))).toBe("2026-08-14");
    expect(isoDate(resolveSpec("next-monday", TUESDAY))).toBe("2026-08-17");
    // Resolved ON a Tuesday, "next tuesday" is a week out, never today.
    expect(isoDate(resolveSpec("next-tuesday", TUESDAY))).toBe("2026-08-18");
  });

  it("crosses month and year boundaries by calendar, not by milliseconds", () => {
    expect(isoDate(resolveSpec("+21d", new Date(2026, 11, 20)))).toBe("2027-01-10");
  });

  it("resolves next-<weekday>+Nd as the weekday offset by N more days", () => {
    // next-friday from TUESDAY is 2026-08-14; +7d lands one week later.
    expect(isoDate(resolveSpec("next-friday+7d", TUESDAY))).toBe("2026-08-21");
    expect(isoDate(resolveSpec("next-monday+7d", TUESDAY))).toBe("2026-08-24");
  });

  it("resolves next-<weekday>-Nd as the weekday offset back by N days", () => {
    expect(isoDate(resolveSpec("next-friday-7d", TUESDAY))).toBe("2026-08-07");
  });

  it("rejects specs it cannot resolve", () => {
    expect(() => resolveSpec("soon", TUESDAY)).toThrow(TemplateError);
    expect(() => resolveSpec("next-caturday", TUESDAY)).toThrow(/unknown weekday/);
    expect(() => resolveSpec("next-caturday+7d", TUESDAY)).toThrow(/unknown weekday/);
  });
});

describe("humanDate", () => {
  it("formats the way a person would type it into an SMS", () => {
    expect(humanDate(new Date(2026, 7, 21))).toBe("Friday 21 August");
    expect(humanDate(new Date(2026, 0, 3))).toBe("Saturday 3 January");
  });
});

describe("TemplateResolver", () => {
  it("resolves both registers of the same date consistently", () => {
    const resolver = new TemplateResolver(TUESDAY);
    expect(resolver.resolve("fly on {{date_h:+14d}} please")).toBe("fly on Tuesday 25 August please");
    expect(resolver.resolve("{{date:+14d}}")).toBe("2026-08-25");
  });

  it("resolves several templates in one string and records each", () => {
    const resolver = new TemplateResolver(TUESDAY);
    expect(resolver.resolve("{{date:+1d}} then {{date:next-friday}}")).toBe(
      "2026-08-12 then 2026-08-14",
    );
    expect(resolver.resolutions).toEqual({
      "{{date:+1d}}": "2026-08-12",
      "{{date:next-friday}}": "2026-08-14",
    });
  });

  it("resolves {{date:next-<weekday>+Nd}} the same way an author would write it in a scenario", () => {
    const resolver = new TemplateResolver(TUESDAY);
    expect(resolver.resolve("{{date:next-friday}} or {{date:next-friday+7d}}")).toBe(
      "2026-08-14 or 2026-08-21",
    );
  });

  it("leaves text without templates untouched", () => {
    const resolver = new TemplateResolver(TUESDAY);
    expect(resolver.resolve("JNK-[A-Z0-9]{6}")).toBe("JNK-[A-Z0-9]{6}");
    expect(resolver.resolutions).toEqual({});
  });

  it("reports the clock reading it resolved against", () => {
    expect(new TemplateResolver(TUESDAY).resolvedAt).toBe(TUESDAY.toISOString());
  });
});
