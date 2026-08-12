import { useId, useState } from "react";
import type { City } from "../lib/api.js";
import { useConfig } from "../lib/config.js";

/**
 * T2 — airport autocomplete that only accepts a value CLICKED from the
 * dropdown. With the trap armed, text typed and left alone is silently
 * cleared on blur (no message, no highlight), so a form filled by typing
 * looks complete right up until it is submitted empty.
 *
 * With the trap disarmed the same input resolves free text against the
 * city list (code or name, case-insensitive), which is what a normal
 * airport picker does.
 */

export interface AutocompleteProps {
  label: string;
  /** Selected city code, or "" when nothing is selected. */
  value: string;
  onChange: (code: string) => void;
  cities: City[];
  name: string;
}

function labelFor(city: City): string {
  return `${city.name} (${city.code})`;
}

function resolve(cities: City[], text: string): City | undefined {
  const query = text.trim().toLowerCase();
  if (!query) return undefined;
  return cities.find(
    (city) =>
      city.code.toLowerCase() === query ||
      city.name.toLowerCase() === query ||
      labelFor(city).toLowerCase() === query,
  );
}

export function Autocomplete({
  label,
  value,
  onChange,
  cities,
  name,
}: AutocompleteProps): JSX.Element {
  const { traps } = useConfig();
  const inputId = useId();
  const selected = cities.find((city) => city.code === value);
  const [text, setText] = useState(selected ? labelFor(selected) : "");
  const [open, setOpen] = useState(false);

  const matches = cities.filter((city) => {
    const query = text.trim().toLowerCase();
    if (!query) return true;
    return city.code.toLowerCase().includes(query) || city.name.toLowerCase().includes(query);
  });

  const pick = (city: City) => {
    setText(labelFor(city));
    setOpen(false);
    onChange(city.code);
  };

  const handleBlur = () => {
    setOpen(false);
    const current = cities.find((city) => city.code === value);
    if (current && text === labelFor(current)) return;

    if (traps.T2) {
      // The trap: anything not picked from the list is dropped, quietly.
      setText("");
      onChange("");
      return;
    }

    const resolved = resolve(cities, text);
    if (resolved) {
      setText(labelFor(resolved));
      onChange(resolved.code);
    } else {
      setText("");
      onChange("");
    }
  };

  return (
    <div className="field">
      <label htmlFor={inputId}>{label}</label>
      <input
        id={inputId}
        name={name}
        type="text"
        autoComplete="off"
        role="combobox"
        aria-expanded={open}
        aria-label={label}
        data-testid={`autocomplete-${name}`}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={handleBlur}
      />
      {open && matches.length > 0 && (
        <ul className="options" role="listbox" aria-label={`${label} suggestions`}>
          {matches.map((city) => (
            <li key={city.code}>
              <button
                type="button"
                role="option"
                aria-selected={city.code === value}
                data-testid={`option-${name}-${city.code}`}
                // Keep focus on the input so the click lands before blur
                // clears the text.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(city)}
              >
                {labelFor(city)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
