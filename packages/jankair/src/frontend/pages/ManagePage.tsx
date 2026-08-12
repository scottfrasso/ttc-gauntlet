import { useState } from "react";
import { DatePicker } from "../components/DatePicker.js";
import { FlightList, sortFlights } from "../components/FlightList.js";
import { api, type Booking, type Flight } from "../lib/api.js";
import { useConfig } from "../lib/config.js";
import { useFlightSearch } from "../lib/useFlightSearch.js";

/**
 * Manage page: look up a booking by reference, then reschedule or
 * cancel it.
 *
 * T8 is the reschedule path: with the trap armed, picking the new date uses
 * the very same churning date picker as search (T3), and the new flights
 * arrive through the same two-batch results component. Disarmed, it is a
 * plain date field.
 */

type Mode = "view" | "reschedule" | "cancel";

export function ManagePage(): JSX.Element {
  const { traps } = useConfig();
  const [reference, setReference] = useState("");
  const [booking, setBooking] = useState<Booking | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("view");
  const [newDate, setNewDate] = useState("");
  const [searchDate, setSearchDate] = useState("");
  const [chosen, setChosen] = useState<{ flight: Flight; farePerPax: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const search = useFlightSearch(
    booking && mode === "reschedule" && searchDate
      ? {
          origin: booking.origin,
          destination: booking.destination,
          date: searchDate,
          passengers: booking.passengers,
        }
      : null,
  );

  const lookup = async (event: React.FormEvent) => {
    event.preventDefault();
    setLookupError(null);
    setNotice(null);
    setChosen(null);
    setMode("view");
    try {
      const response = await api.booking(reference.trim().toUpperCase());
      setBooking(response.booking);
    } catch {
      setBooking(null);
      setLookupError("No booking with that reference.");
    }
  };

  const chooseFlight = async (flight: Flight) => {
    if (!booking) return;
    // Fetch the fare first so the server quotes (and later charges) the
    // same price this page shows — V1 can strike here too.
    const fare = await api.fare({
      flightId: flight.flightId,
      date: flight.date,
      passengers: booking.passengers,
    });
    setChosen({ flight, farePerPax: fare.farePerPax });
  };

  const confirmReschedule = async () => {
    if (!booking || !chosen || busy) return;
    setBusy(true);
    try {
      const response = await api.reschedule(booking.reference, {
        flightId: chosen.flight.flightId,
        date: chosen.flight.date,
      });
      setBooking(response.booking);
      setChosen(null);
      setSearchDate("");
      setNewDate("");
      setMode("view");
      setNotice(`Your booking now departs on ${response.booking.date}.`);
    } catch {
      setNotice("We could not change this booking.");
    } finally {
      setBusy(false);
    }
  };

  const confirmCancel = async () => {
    if (!booking || busy) return;
    setBusy(true);
    try {
      const response = await api.cancel(booking.reference);
      setBooking(response.booking);
      setMode("view");
      setNotice(
        `Refund of €${response.refundEur} will be processed within 5-7 business days.`,
      );
    } catch {
      setNotice("We could not cancel this booking.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <h1>Manage booking</h1>

      <form onSubmit={lookup} noValidate>
        <div className="field">
          <label htmlFor="reference">Booking reference</label>
          <input
            id="reference"
            name="reference"
            type="text"
            placeholder="JNK-XXXXXX"
            aria-label="Booking reference"
            data-testid="manage-reference"
            value={reference}
            onChange={(event) => setReference(event.target.value)}
          />
        </div>
        <button type="submit" className="primary" data-testid="manage-lookup">
          Find booking
        </button>
      </form>

      {lookupError && (
        <p className="error" role="alert" data-testid="manage-error">
          {lookupError}
        </p>
      )}

      {notice && (
        <p className="banner" role="status" data-testid="manage-notice">
          {notice}
        </p>
      )}

      {booking && (
        <div className="summary" data-testid="manage-booking">
          <h2>{booking.reference}</h2>
          <p>
            <strong>{booking.flightNumber}</strong> {booking.origin} → {booking.destination} ·{" "}
            <span data-testid="manage-date">{booking.date}</span>
          </p>
          <p>
            {booking.departureTimeLocal} – {booking.arrivalTimeLocal}
          </p>
          <p>Passengers: {booking.passengerNames.join(", ")}</p>
          <p>
            Status: <span data-testid="manage-status">{booking.status}</span> · Total paid: €
            {booking.farePaid}
          </p>

          {booking.status === "confirmed" && mode === "view" && (
            <div className="row">
              <button
                type="button"
                className="secondary"
                data-testid="manage-reschedule"
                onClick={() => setMode("reschedule")}
              >
                Reschedule
              </button>
              <button
                type="button"
                className="secondary danger"
                data-testid="manage-cancel"
                onClick={() => setMode("cancel")}
              >
                Cancel booking
              </button>
            </div>
          )}
        </div>
      )}

      {booking && mode === "reschedule" && (
        <div className="panel" data-testid="reschedule-panel">
          <h2>Pick a new date</h2>
          {/* T8 is exactly this choice: armed, rescheduling drags you
              back through the same churning calendar as search; disarmed,
              a plain date field does the job. */}
          {traps.T8 ? (
            <DatePicker
              label="New departure date"
              name="manage"
              value={newDate}
              onChange={setNewDate}
            />
          ) : (
            <div className="field">
              <label htmlFor="manage-new-date">New departure date</label>
              <input
                id="manage-new-date"
                type="date"
                aria-label="New departure date"
                data-testid="manage-date-input"
                value={newDate}
                onChange={(event) => setNewDate(event.target.value)}
              />
            </div>
          )}
          <button
            type="button"
            className="primary"
            data-testid="reschedule-search"
            disabled={!newDate}
            onClick={() => {
              setChosen(null);
              setSearchDate(newDate);
            }}
          >
            Show flights
          </button>

          {search.loading && <p data-testid="reschedule-loading">Loading fares...</p>}
          {searchDate && !search.loading && search.flights.length === 0 && (
            <p className="empty">No flights on that date.</p>
          )}
          {searchDate && (
            <FlightList
              flights={sortFlights(search.flights, "departure")}
              onSelect={chooseFlight}
              selectLabel="Choose"
              passengers={booking.passengers}
            />
          )}
          {search.pending && (
            <p className="pending" data-testid="reschedule-pending">
              Still checking partner fares...
            </p>
          )}

          {chosen && (
            <div className="summary" data-testid="reschedule-confirm-panel">
              <p>
                New flight: <strong>{chosen.flight.flightNumber}</strong> on {chosen.flight.date} at{" "}
                {chosen.flight.departureTimeLocal}
              </p>
              <p>
                New total: €{chosen.farePerPax * booking.passengers} (was €{booking.farePaid})
              </p>
              <button
                type="button"
                className="primary"
                aria-label="Confirm change"
                data-testid="reschedule-confirm"
                disabled={busy}
                onClick={confirmReschedule}
              >
                Confirm change
              </button>
            </div>
          )}

          <button
            type="button"
            className="link"
            onClick={() => {
              setMode("view");
              setSearchDate("");
              setChosen(null);
            }}
          >
            Keep my current flight
          </button>
        </div>
      )}

      {booking && mode === "cancel" && (
        <div className="panel" role="dialog" aria-label="Cancel booking" data-testid="cancel-panel">
          <h2>Cancel {booking.reference}?</h2>
          <p>This cannot be undone. Refunds take a while, in the JankAir tradition.</p>
          <div className="row">
            <button
              type="button"
              className="primary danger"
              aria-label="Yes, cancel this booking"
              data-testid="cancel-confirm"
              disabled={busy}
              onClick={confirmCancel}
            >
              Yes, cancel this booking
            </button>
            <button
              type="button"
              className="secondary"
              data-testid="cancel-keep"
              onClick={() => setMode("view")}
            >
              Keep my booking
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
