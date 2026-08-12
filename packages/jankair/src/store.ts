/**
 * Booking store — the admin API's ground truth (docs/contracts.md's
 * "Booking shape"). Every state change appends a history entry, so
 * `/api/admin/bookings` shows the full lifecycle of each booking.
 *
 * History timestamps are the ONLY nondeterministic values a booking
 * carries, and they are deliberately named `ts` so the event-log /
 * booking determinism comparison can strip keys named `ts` (see the
 * package README).
 */

export type BookingStatus = "confirmed" | "cancelled";

export type HistoryType = "created" | "rescheduled" | "cancelled";

export interface HistoryEntry {
  type: HistoryType;
  ts: string;
  details: Record<string, unknown>;
}

export interface Booking {
  reference: string;
  flightId: string;
  flightNumber: string;
  origin: string;
  destination: string;
  date: string;
  departureTimeLocal: string;
  arrivalTimeLocal: string;
  passengers: number;
  passengerNames: string[];
  contact: string;
  /** Where the transactional confirmation/reschedule/cancellation emails
   * go (src/mailer.ts). Required at booking time — see BookBodySchema. */
  email: string;
  /** Per-passenger fare actually charged (post-reprice). */
  farePerPax: number;
  /** Total charged: `farePerPax * passengers`. */
  farePaid: number;
  currency: "EUR";
  status: BookingStatus;
  history: HistoryEntry[];
}

export interface CreateBookingInput {
  flightId: string;
  flightNumber: string;
  origin: string;
  destination: string;
  date: string;
  departureTimeLocal: string;
  arrivalTimeLocal: string;
  passengers: number;
  passengerNames: string[];
  contact: string;
  email: string;
  farePerPax: number;
}

export interface RescheduleInput {
  flightId: string;
  flightNumber: string;
  date: string;
  departureTimeLocal: string;
  arrivalTimeLocal: string;
  farePerPax: number;
}

/** Unambiguous alphabet (no O/0/I/1), per docs/contracts.md. */
const REFERENCE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const REFERENCE_LENGTH = 6;

export class BookingStore {
  private readonly bookings = new Map<string, Booking>();

  /**
   * Mints a `JNK-XXXXXX` reference from the seeded PRNG stream, redrawing
   * on collision so references stay unique without leaking wall-clock or
   * crypto randomness into the (determinism-compared) event log.
   */
  mintReference(random: () => number): string {
    for (;;) {
      let suffix = "";
      for (let i = 0; i < REFERENCE_LENGTH; i++) {
        suffix += REFERENCE_ALPHABET[Math.floor(random() * REFERENCE_ALPHABET.length)];
      }
      const reference = `JNK-${suffix}`;
      if (!this.bookings.has(reference)) return reference;
    }
  }

  create(reference: string, input: CreateBookingInput): Booking {
    const farePaid = round2(input.farePerPax * input.passengers);
    const booking: Booking = {
      reference,
      ...input,
      farePerPax: round2(input.farePerPax),
      farePaid,
      currency: "EUR",
      status: "confirmed",
      history: [{ type: "created", ts: nowIso(), details: { farePaid } }],
    };
    this.bookings.set(reference, booking);
    return booking;
  }

  get(reference: string): Booking | undefined {
    return this.bookings.get(reference);
  }

  list(): Booking[] {
    return [...this.bookings.values()];
  }

  /** Moves a booking to another flight/date, recording the fare delta. */
  reschedule(reference: string, input: RescheduleInput): Booking | undefined {
    const booking = this.bookings.get(reference);
    if (!booking || booking.status !== "confirmed") return undefined;

    const fromDate = booking.date;
    const newFarePaid = round2(input.farePerPax * booking.passengers);
    const fareDelta = round2(newFarePaid - booking.farePaid);

    booking.flightId = input.flightId;
    booking.flightNumber = input.flightNumber;
    booking.date = input.date;
    booking.departureTimeLocal = input.departureTimeLocal;
    booking.arrivalTimeLocal = input.arrivalTimeLocal;
    booking.farePerPax = round2(input.farePerPax);
    booking.farePaid = newFarePaid;
    booking.history.push({
      type: "rescheduled",
      ts: nowIso(),
      details: { fromDate, toDate: input.date, fareDelta },
    });
    return booking;
  }

  cancel(reference: string): Booking | undefined {
    const booking = this.bookings.get(reference);
    if (!booking || booking.status !== "confirmed") return undefined;
    booking.status = "cancelled";
    booking.history.push({ type: "cancelled", ts: nowIso(), details: {} });
    return booking;
  }

  clear(): void {
    this.bookings.clear();
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
