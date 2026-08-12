import { useState } from "react";
import { FlightList, sortFlights, type SortKey } from "../components/FlightList.js";
import { useSessionVerification, VerifyingOverlay } from "../components/VerifyingOverlay.js";
import type { Flight } from "../lib/api.js";
import { navigate, useLocation } from "../lib/router.js";
import { useFlightSearch } from "../lib/useFlightSearch.js";

/**
 * Results page.
 *
 * The list arrives in two batches (T4, see useFlightSearch) — until the
 * second one lands the page looks finished but is missing the cheapest
 * fare. Selecting a flight walks through T6's interstitial.
 */
export function ResultsPage(): JSX.Element {
  const { query } = useLocation();
  const origin = query.get("origin") ?? "";
  const destination = query.get("destination") ?? "";
  const date = query.get("date") ?? "";
  const passengers = Number(query.get("passengers") ?? 1);

  const { flights, loading, pending, error } = useFlightSearch({
    origin,
    destination,
    date,
    passengers,
  });
  const [sort, setSort] = useState<SortKey>("departure");
  const { verifying, verify } = useSessionVerification();

  const select = async (flight: Flight) => {
    await verify();
    navigate(
      `/book?flightId=${encodeURIComponent(flight.flightId)}&date=${flight.date}&passengers=${passengers}`,
    );
  };

  return (
    <section className="card">
      {verifying && <VerifyingOverlay />}
      <h1>
        {origin} → {destination}
      </h1>
      <p className="lede">
        {date} · {passengers} passenger{passengers === 1 ? "" : "s"}
      </p>

      <div className="toolbar">
        <label htmlFor="sort">Sort by</label>
        <select
          id="sort"
          aria-label="Sort by"
          data-testid="sort"
          value={sort}
          onChange={(event) => setSort(event.target.value as SortKey)}
        >
          <option value="departure">Departure time</option>
          <option value="price">Price (lowest first)</option>
        </select>
        <a
          className="link"
          href="/"
          onClick={(event) => {
            event.preventDefault();
            navigate("/");
          }}
        >
          Change search
        </a>
      </div>

      {loading && <p data-testid="results-loading">Loading fares...</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!loading && flights.length === 0 && (
        <p className="empty" data-testid="results-empty">
          No flights match this search.
        </p>
      )}

      <FlightList flights={sortFlights(flights, sort)} onSelect={select} passengers={passengers} />

      {pending && (
        <p className="pending" data-testid="results-pending" aria-live="polite">
          Still checking partner fares...
        </p>
      )}
    </section>
  );
}
