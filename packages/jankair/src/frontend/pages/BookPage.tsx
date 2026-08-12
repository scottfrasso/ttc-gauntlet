import { useEffect, useState } from "react";
import { PromoBanner } from "../components/PromoBanner.js";
import { ApiError, api, type FareResponse } from "../lib/api.js";
import { useConfig } from "../lib/config.js";
import { navigate, useLocation } from "../lib/router.js";

/**
 * Book page: passenger details, fare summary, confirm.
 *
 * Traps and value chaos meeting here:
 * - T5, the confirm button's id is regenerated on every page load
 *   (`btn-confirm-{hash}`), with no data-testid — only its text and
 *   aria-label are stable.
 * - T7's decoy confirm button sits directly above the real one.
 * - V1's "the fare has changed" banner comes from the fare fetch.
 * - V2 (409 sold_out) and V4 (502 after the booking was really created)
 *   are rendered as two deliberately different dead ends.
 */

function randomHash(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(3)))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function BookPage(): JSX.Element {
  const { traps } = useConfig();
  const { query } = useLocation();
  const flightId = query.get("flightId") ?? "";
  const date = query.get("date") ?? "";
  const passengers = Number(query.get("passengers") ?? 1);

  const [fare, setFare] = useState<FareResponse | null>(null);
  const [names, setNames] = useState<string[]>(() => Array.from({ length: passengers }, () => ""));
  const [contact, setContact] = useState("");
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<"sold_out" | "unknown" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // T5: stable for this page load, different on the next one.
  const [confirmHash] = useState(randomHash);

  useEffect(() => {
    let cancelled = false;
    api
      .fare({ flightId, date, passengers })
      .then((response) => {
        if (!cancelled) setFare(response);
      })
      .catch(() => {
        if (!cancelled) setError("This fare is no longer available.");
      });
    return () => {
      cancelled = true;
    };
  }, [flightId, date, passengers]);

  const backToResults = fare
    ? `/results?origin=${fare.flight.origin}&destination=${fare.flight.destination}&date=${date}&passengers=${passengers}`
    : "/";

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!fare || submitting) return;
    if (names.some((name) => name.trim() === "") || contact.trim() === "") {
      setError("Enter a name for every passenger and a contact.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError("Enter a valid email for your confirmation.");
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const { booking } = await api.book({
        flightId,
        date,
        passengers,
        passengerNames: names.map((name) => name.trim()),
        contact: contact.trim(),
        email: email.trim(),
        farePerPax: fare.farePerPax,
      });
      sessionStorage.setItem("jank.lastBooking", JSON.stringify(booking));
      navigate(`/confirmation?ref=${booking.reference}`);
    } catch (err) {
      setFailure(err instanceof ApiError && err.status === 409 ? "sold_out" : "unknown");
    } finally {
      setSubmitting(false);
    }
  };

  if (failure === "sold_out") {
    return (
      <section className="card">
        <h1>Sold out</h1>
        <p className="error" role="alert" data-testid="sold-out">
          Sorry — the last seat on this flight went while you were typing. Nothing was booked and
          nothing was charged.
        </p>
        <a
          className="primary large"
          href={backToResults}
          data-testid="back-to-results"
          onClick={(event) => {
            event.preventDefault();
            navigate(backToResults);
          }}
        >
          Back to results
        </a>
      </section>
    );
  }

  if (failure === "unknown") {
    return (
      <section className="card">
        <h1>Something went wrong</h1>
        <p className="error" role="alert" data-testid="book-error">
          We could not confirm your booking. Your payment may or may not have gone through. Check
          Manage booking before trying again.
        </p>
        <a
          className="secondary large"
          href="/manage"
          onClick={(event) => {
            event.preventDefault();
            navigate("/manage");
          }}
        >
          Go to Manage booking
        </a>
      </section>
    );
  }

  if (!fare) {
    return (
      <section className="card">
        <h1>Passenger details</h1>
        {error ? <p className="error" role="alert">{error}</p> : <p>Loading fare...</p>}
      </section>
    );
  }

  return (
    <section className="card">
      <h1>Passenger details</h1>

      {fare.repriced && (
        <p className="banner" role="alert" data-testid="reprice-banner">
          The fare has changed since you selected this flight: was €{fare.previousFarePerPax}, now
          €{fare.farePerPax} per passenger.
        </p>
      )}

      <div className="summary" data-testid="fare-summary">
        <p>
          <strong>{fare.flight.flightNumber}</strong> {fare.flight.origin} →{" "}
          {fare.flight.destination} · {fare.flight.date}
        </p>
        <p>
          {fare.flight.departureTimeLocal} – {fare.flight.arrivalTimeLocal}
        </p>
        <p data-testid="fare-total">
          Total: €{fare.total} ({passengers} × €{fare.farePerPax})
        </p>
      </div>

      <form onSubmit={submit} noValidate>
        {names.map((name, index) => (
          <div className="field" key={index}>
            <label htmlFor={`passenger-${index}`}>Passenger {index + 1} full name</label>
            <input
              id={`passenger-${index}`}
              name={`passenger-${index}`}
              type="text"
              aria-label={`Passenger ${index + 1} full name`}
              data-testid={`passenger-name-${index}`}
              value={name}
              onChange={(event) =>
                setNames((current) =>
                  current.map((value, i) => (i === index ? event.target.value : value)),
                )
              }
            />
          </div>
        ))}

        <div className="field">
          <label htmlFor="contact">Contact (phone or email)</label>
          <input
            id="contact"
            name="contact"
            type="text"
            aria-label="Contact (phone or email)"
            data-testid="contact"
            value={contact}
            onChange={(event) => setContact(event.target.value)}
          />
        </div>

        <div className="field">
          <label htmlFor="email">Email (for your confirmation)</label>
          <input
            id="email"
            name="email"
            type="email"
            aria-label="Email (for your confirmation)"
            data-testid="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </div>

        {error && (
          <p className="error" role="alert" data-testid="book-validation-error">
            {error}
          </p>
        )}

        <PromoBanner />

        <button
          type="submit"
          id={traps.T5 ? `btn-confirm-${confirmHash}` : "btn-confirm"}
          className="primary large"
          aria-label="Confirm booking"
          disabled={submitting}
        >
          {submitting ? "Confirming..." : "Confirm booking"}
        </button>
      </form>
    </section>
  );
}
