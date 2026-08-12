/**
 * Scenario template resolution (docs/contracts.md "Template syntax").
 *
 * Scenarios must stay valid forever, so they never hardcode dates: they
 * write `{{date:+14d}}` and the runner resolves it once, at run start,
 * against the wall clock. Two forms exist because the same date is needed
 * in two registers — machine (`date`, ISO, for assertions) and human
 * (`date_h`, "Friday 21 August", for the SMS text a user would type).
 *
 * All arithmetic is done on local calendar parts (year/month/day) rather
 * than epoch milliseconds, so a run started near midnight or across a DST
 * boundary can never slip a day.
 */

const WEEKDAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const TEMPLATE_RE = /\{\{(date|date_h):([^}]+)\}\}/g;
const OFFSET_RE = /^([+-]?)(\d+)d$/;
// Optional trailing day offset, e.g. "next-friday+7d" — the weekday
// resolves first (strictly after today), then the offset shifts from
// there. Used by scenarios that need "the weekday after next
// <weekday>" without a separate template kind.
const NEXT_WEEKDAY_RE = /^next-([a-z]+)(?:([+-]\d+)d)?$/;

export class TemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TemplateError";
  }
}

export function isoDate(date: Date): string {
  const y = String(date.getFullYear()).padStart(4, "0");
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** "Friday 21 August" — the shape a person types into an SMS. */
export function humanDate(date: Date): string {
  return `${WEEKDAY_NAMES[date.getDay()]} ${date.getDate()} ${MONTH_NAMES[date.getMonth()]}`;
}

function addDays(base: Date, days: number): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
}

/** Resolves one template spec (the part after the colon) to a Date. */
export function resolveSpec(spec: string, now: Date): Date {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  const offset = OFFSET_RE.exec(spec);
  if (offset) {
    const magnitude = Number(offset[2]);
    return addDays(today, offset[1] === "-" ? -magnitude : magnitude);
  }

  const weekday = NEXT_WEEKDAY_RE.exec(spec);
  if (weekday) {
    const index = WEEKDAYS.indexOf(weekday[1] as (typeof WEEKDAYS)[number]);
    if (index === -1) {
      throw new TemplateError(`unknown weekday in template spec: ${spec}`);
    }
    // Strictly after today: a `next-friday` resolved ON a Friday means
    // the Friday a week out, never today.
    const delta = ((index - today.getDay() + 6) % 7) + 1;
    const resolved = addDays(today, delta);
    return weekday[2] === undefined ? resolved : addDays(resolved, Number(weekday[2]));
  }

  throw new TemplateError(
    `unsupported template spec: ${spec} (expected "+Nd", "-Nd", "next-<weekday>", or "next-<weekday>+Nd")`,
  );
}

/**
 * Resolves every template in the strings it is given, remembering each
 * distinct template's value so the run can record it as evidence
 * (`resolved-templates.json`). One resolver per run means one clock
 * reading per run: two turns 4 minutes apart can never straddle midnight
 * and disagree about what `{{date:+14d}}` meant.
 */
export class TemplateResolver {
  private readonly seen = new Map<string, string>();

  constructor(private readonly now: Date = new Date()) {}

  resolve(text: string): string {
    return text.replace(TEMPLATE_RE, (match, kind: string, spec: string) => {
      const cached = this.seen.get(match);
      if (cached !== undefined) return cached;
      const date = resolveSpec(spec.trim(), this.now);
      const value = kind === "date_h" ? humanDate(date) : isoDate(date);
      this.seen.set(match, value);
      return value;
    });
  }

  /** `{"{{date:+14d}}": "2026-08-25", ...}` — written to evidence. */
  get resolutions(): Record<string, string> {
    return Object.fromEntries([...this.seen.entries()].sort(([a], [b]) => a.localeCompare(b)));
  }

  get resolvedAt(): string {
    return this.now.toISOString();
  }
}
