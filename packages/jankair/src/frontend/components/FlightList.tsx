import type { Flight } from "../lib/api.js";

/**
 * Flight cards, shared by /results and the /manage reschedule flow.
 *
 * Times are printed exactly as the API returns them: bare `HH:MM` in each
 * airport's own local time, with NO timezone marker anywhere. Nothing
 * here labels, converts, or annotates them.
 */

export type SortKey = "departure" | "price";

export function sortFlights(flights: Flight[], sort: SortKey): Flight[] {
  const sorted = [...flights];
  sorted.sort((a, b) =>
    sort === "price"
      ? a.priceEur - b.priceEur || a.departureTimeLocal.localeCompare(b.departureTimeLocal)
      : a.departureTimeLocal.localeCompare(b.departureTimeLocal),
  );
  return sorted;
}

export interface FlightListProps {
  flights: Flight[];
  onSelect: (flight: Flight) => void;
  selectLabel?: string;
  passengers: number;
}

export function FlightList({
  flights,
  onSelect,
  selectLabel = "Select",
  passengers,
}: FlightListProps): JSX.Element {
  return (
    <ul className="flights" data-testid="flight-list">
      {flights.map((flight) => (
        <li key={flight.flightId} className="flight-card" data-testid={`flight-${flight.flightId}`}>
          <div className="flight-main">
            <span className="flight-number">{flight.flightNumber}</span>
            <span className="flight-route">
              {flight.origin} → {flight.destination}
            </span>
            <span className="flight-times" data-testid={`times-${flight.flightId}`}>
              {flight.departureTimeLocal} – {flight.arrivalTimeLocal}
            </span>
          </div>
          <div className="flight-side">
            <span className="price" data-testid={`price-${flight.flightId}`}>
              €{flight.priceEur}
            </span>
            <span className="price-note">per passenger × {passengers}</span>
            <button
              type="button"
              className="primary"
              aria-label={`${selectLabel} flight ${flight.flightNumber} departing ${flight.departureTimeLocal} for €${flight.priceEur}`}
              data-testid={`select-${flight.flightId}`}
              onClick={() => onSelect(flight)}
            >
              {selectLabel}
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}
