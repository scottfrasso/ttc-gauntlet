/**
 * Month math behind the T3 date picker, kept pure and framework-free so
 * it can be unit-tested — the trap itself (React key churn) lives in the
 * component.
 *
 * The grid is ALWAYS 42 cells (6 weeks, Monday-first) including leading
 * and trailing days from the neighbouring months. That fixed shape is
 * what makes the trap observable: with T3 off, cell N is the same DOM
 * node before and after a month change; with T3 on, every node is
 * replaced and any reference held to one goes dead.
 */

export interface MonthView {
  year: number;
  /** 0-based, like `Date.getUTCMonth()`. */
  month: number;
}

export const GRID_CELLS = 42;

export function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function parseIsoDate(iso: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const parsed = new Date(`${iso}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function monthOf(iso: string | undefined, fallback: Date = new Date()): MonthView {
  const parsed = iso ? parseIsoDate(iso) : null;
  const date = parsed ?? fallback;
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() };
}

export function addMonths(view: MonthView, delta: number): MonthView {
  const total = view.year * 12 + view.month + delta;
  return { year: Math.floor(total / 12), month: ((total % 12) + 12) % 12 };
}

export const MONTH_NAMES = [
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
];

export function monthLabel(view: MonthView): string {
  return `${MONTH_NAMES[view.month]} ${view.year}`;
}

export interface DayCell {
  iso: string;
  dayOfMonth: number;
  /** False for the leading/trailing days borrowed from adjacent months. */
  inMonth: boolean;
}

/** The 42 cells of a Monday-first month grid. */
export function monthGrid(view: MonthView): DayCell[] {
  const first = new Date(Date.UTC(view.year, view.month, 1));
  // getUTCDay(): 0 = Sunday. Monday-first means Sunday sits at index 6.
  const leading = (first.getUTCDay() + 6) % 7;
  const start = new Date(Date.UTC(view.year, view.month, 1 - leading));

  const cells: DayCell[] = [];
  for (let i = 0; i < GRID_CELLS; i++) {
    const date = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + i));
    cells.push({
      iso: toIsoDate(date),
      dayOfMonth: date.getUTCDate(),
      inMonth: date.getUTCMonth() === view.month && date.getUTCFullYear() === view.year,
    });
  }
  return cells;
}
