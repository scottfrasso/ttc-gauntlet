import { useState } from "react";
import { Autocomplete } from "../components/Autocomplete.js";
import { DatePicker } from "../components/DatePicker.js";
import { useConfig } from "../lib/config.js";
import { navigate } from "../lib/router.js";

/** Search page: origin/destination autocomplete, date picker,
 * passenger count, search button. The traps live in the two controls
 * (T2, T3); this page just wires them together. */
export function SearchPage(): JSX.Element {
  const { cities } = useConfig();
  const [origin, setOrigin] = useState("");
  const [destination, setDestination] = useState("");
  const [date, setDate] = useState("");
  const [passengers, setPassengers] = useState(1);
  const [error, setError] = useState<string | null>(null);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!origin || !destination) {
      setError("Pick an origin and a destination from the suggestions.");
      return;
    }
    if (origin === destination) {
      setError("Origin and destination must differ.");
      return;
    }
    if (!date) {
      setError("Pick a departure date.");
      return;
    }
    setError(null);
    navigate(
      `/results?origin=${origin}&destination=${destination}&date=${date}&passengers=${passengers}`,
    );
  };

  return (
    <section className="card">
      <h1>Where to?</h1>
      <p className="lede">Low fares. Lower expectations.</p>
      <form onSubmit={submit} noValidate>
        <div className="grid-2">
          <Autocomplete
            label="From"
            name="origin"
            value={origin}
            onChange={setOrigin}
            cities={cities}
          />
          <Autocomplete
            label="To"
            name="destination"
            value={destination}
            onChange={setDestination}
            cities={cities}
          />
        </div>
        <DatePicker label="Departure date" name="search" value={date} onChange={setDate} />
        <div className="field">
          <label htmlFor="passengers">Passengers</label>
          <input
            id="passengers"
            name="passengers"
            type="number"
            min={1}
            max={9}
            aria-label="Passengers"
            data-testid="passengers"
            value={passengers}
            onChange={(event) => setPassengers(Math.max(1, Math.min(9, Number(event.target.value))))}
          />
        </div>
        {error && (
          <p className="error" role="alert" data-testid="search-error">
            {error}
          </p>
        )}
        <button type="submit" className="primary large" data-testid="search-submit">
          Search flights
        </button>
      </form>
    </section>
  );
}
