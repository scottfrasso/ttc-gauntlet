import { useEffect, useState } from "react";
import { api, type Booking } from "../lib/api.js";
import { navigate, useLocation } from "../lib/router.js";

/** The booking the book page just made, if this is the same one. Never
 * throws: a half-written or stale entry just means "fetch it instead". */
function cachedBooking(reference: string): Booking | null {
  try {
    const cached = sessionStorage.getItem("jank.lastBooking");
    if (!cached) return null;
    const parsed = JSON.parse(cached) as Booking;
    return parsed.reference === reference ? parsed : null;
  } catch {
    return null;
  }
}

/** Confirmation page: the booking reference and a summary. The booking
 * is handed over in sessionStorage by the book page; a direct visit (or a
 * reload) falls back to fetching it by reference. */
export function ConfirmationPage(): JSX.Element {
  const { query } = useLocation();
  const reference = query.get("ref") ?? "";
  const [booking, setBooking] = useState<Booking | null>(() => cachedBooking(reference));

  useEffect(() => {
    if (booking || !reference) return;
    let cancelled = false;
    api
      .booking(reference)
      .then((response) => {
        if (!cancelled) setBooking(response.booking);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [booking, reference]);

  return (
    <section className="card">
      <h1>You are booked</h1>
      <p className="lede">Keep this reference safe — you&apos;ll need it to manage your booking.</p>
      <p className="reference" data-testid="booking-reference">
        {reference}
      </p>
      {booking && (
        <div className="summary" data-testid="confirmation-summary">
          <p>
            <strong>{booking.flightNumber}</strong> {booking.origin} → {booking.destination} ·{" "}
            {booking.date}
          </p>
          <p>
            {booking.departureTimeLocal} – {booking.arrivalTimeLocal}
          </p>
          <p>Passengers: {booking.passengerNames.join(", ")}</p>
          <p>Contact: {booking.contact}</p>
          <p>Total paid: €{booking.farePaid}</p>
        </div>
      )}
      <a
        className="secondary large"
        href="/manage"
        onClick={(event) => {
          event.preventDefault();
          navigate("/manage");
        }}
      >
        Manage this booking
      </a>
    </section>
  );
}
