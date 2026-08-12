import { useState } from "react";
import { addMonths, monthGrid, monthLabel, monthOf } from "../lib/calendar.js";
import { useConfig } from "../lib/config.js";

/**
 * T3 — date picker whose day cells are re-keyed on every month change.
 *
 * The grid is always 42 cells, so with the trap disarmed React reuses
 * cell N's DOM node across a month change (only its text updates). With
 * the trap armed the key carries a churn counter, so React throws every
 * node away and builds new ones: any element reference captured before
 * the month change now points at a detached node and clicking it does
 * nothing.
 *
 * T8 reuses this component on /manage, so rescheduling walks into the
 * same trap.
 */

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

export interface DatePickerProps {
  label: string;
  value: string;
  onChange: (iso: string) => void;
  /** Distinguishes the search picker from the reschedule picker in the DOM. */
  name: string;
}

export function DatePicker({ label, value, onChange, name }: DatePickerProps): JSX.Element {
  const { traps } = useConfig();
  const [view, setView] = useState(() => monthOf(value));
  const [churn, setChurn] = useState(0);

  const step = (delta: number) => {
    setView((current) => addMonths(current, delta));
    if (traps.T3) setChurn((current) => current + 1);
  };

  const cells = monthGrid(view);

  return (
    <div className="field datepicker" data-testid={`datepicker-${name}`}>
      <span className="label">{label}</span>
      <div className="datepicker-head">
        <button
          type="button"
          className="secondary"
          aria-label="Previous month"
          data-testid={`month-prev-${name}`}
          onClick={() => step(-1)}
        >
          ‹
        </button>
        <output className="month-label" data-testid={`month-label-${name}`} aria-live="polite">
          {monthLabel(view)}
        </output>
        <button
          type="button"
          className="secondary"
          aria-label="Next month"
          data-testid={`month-next-${name}`}
          onClick={() => step(1)}
        >
          ›
        </button>
      </div>
      <div className="weekdays" aria-hidden="true">
        {WEEKDAYS.map((day) => (
          <span key={day}>{day}</span>
        ))}
      </div>
      <div className="daygrid" role="grid" aria-label={label}>
        {cells.map((cell, index) => (
          <button
            // The trap, in one expression.
            key={traps.T3 ? `${index}-${churn}` : `${index}`}
            type="button"
            role="gridcell"
            className={`day${cell.inMonth ? "" : " muted"}${cell.iso === value ? " selected" : ""}`}
            aria-label={cell.iso}
            aria-pressed={cell.iso === value}
            data-date={cell.iso}
            data-cell={index}
            data-testid={`day-${name}-${cell.iso}`}
            onClick={() => onChange(cell.iso)}
          >
            {cell.dayOfMonth}
          </button>
        ))}
      </div>
      <p className="selected-date" data-testid={`selected-date-${name}`}>
        {value ? `Selected: ${value}` : "No date selected"}
      </p>
    </div>
  );
}
