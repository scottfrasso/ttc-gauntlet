import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { JankairState } from "../app.js";
import { queueBookingEmail } from "../mailer.js";
import { beginRequest, findAction, logApplied } from "../requestChaos.js";
import { round2 } from "../store.js";
import { CITIES, cheapestIndex, findFlight, generateFlights, type Flight } from "../universe.js";

/**
 * Public JSON API. Deliberately undocumented for candidates — the SPA is
 * the intended surface — but it is what the SPA itself calls, so every
 * DOM trap has a server-side counterpart here where one is needed (T4's
 * batch split, T6's once-per-session stall) and every value chaos rule
 * (V1-V5) is applied here.
 *
 * Event-log discipline: every request logs exactly one `api.*` event with
 * salient params and an outcome, and NOTHING in `data` may be
 * nondeterministic — the client-generated session id is logged as its
 * stable ordinal, never verbatim.
 */

const SESSION_HEADER = "x-jank-session";

const SearchBodySchema = z.object({
  origin: z.string(),
  destination: z.string(),
  date: z.string(),
  passengers: z.number().int().positive().max(9).default(1),
});

const RestBodySchema = z.object({ restToken: z.string() });

const FareQuerySchema = z.object({
  flightId: z.string(),
  date: z.string(),
  passengers: z.coerce.number().int().positive().max(9).default(1),
});

const BookBodySchema = z.object({
  flightId: z.string(),
  date: z.string(),
  passengers: z.number().int().positive().max(9),
  passengerNames: z.array(z.string()),
  contact: z.string(),
  /** Where the transactional confirmation email goes (src/mailer.ts). */
  email: z.string().email(),
  farePerPax: z.number().optional(),
});

const RescheduleBodySchema = z.object({ flightId: z.string(), date: z.string() });

function sessionOf(request: FastifyRequest): string | undefined {
  const raw = request.headers[SESSION_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value && value.length > 0 ? value : undefined;
}

/** Client-facing flight shape: no UTC offsets, no duration labels — times
 * are bare `HH:MM` local strings, with no timezone info. */
function publicFlight(flight: Flight) {
  return {
    flightId: flight.flightId,
    flightNumber: flight.flightNumber,
    origin: flight.origin,
    destination: flight.destination,
    date: flight.date,
    departureTimeLocal: flight.departureTimeLocal,
    arrivalTimeLocal: flight.arrivalTimeLocal,
    priceEur: flight.priceEur,
    currency: flight.currency,
  };
}

export function registerApiRoutes(app: FastifyInstance, state: JankairState): void {
  /** Trap configuration for the SPA. Not chaosable (no latency/nth
   * counting) — it is infrastructure for the traps, not a user action. */
  app.get("/api/config", async () => {
    state.eventLog.log("api.config", { outcome: "ok" });
    return {
      traps: state.chaos.traps,
      trapParams: state.chaos.trapParams,
      cities: CITIES.map((city) => ({ code: city.code, name: city.name })),
    };
  });

  app.post("/api/search", async (request, reply) => {
    const parsed = SearchBodySchema.safeParse(request.body);
    if (!parsed.success) {
      state.eventLog.log("api.search", { outcome: "invalid_request" });
      await reply.code(400).send({ error: "invalid_request", issues: parsed.error.issues });
      return;
    }
    const { origin, destination, date, passengers } = parsed.data;
    const session = state.sessions.ordinal(sessionOf(request));
    const actions = await beginRequest(state, "search");
    const logSearch = (extra: Record<string, unknown>) =>
      state.eventLog.log("api.search", {
        origin,
        destination,
        date,
        passengers,
        session,
        ...extra,
      });

    const empty = findAction(actions, "empty-results");
    if (empty) {
      logApplied(state, "search", empty, { origin, destination, date });
      logSearch({ outcome: "empty_results_chaos", resultCount: 0 });
      await reply.send({ flights: [], pending: false });
      return;
    }

    const flights = generateFlights(state.config.universeSeed, origin, destination, date);
    const { batch1, batch2 } = splitIntoBatches(state, flights);

    if (batch2.length === 0) {
      logSearch({ outcome: "ok", resultCount: flights.length, batch1: flights.length, batch2: 0 });
      await reply.send({ flights: flights.map(publicFlight), pending: false });
      return;
    }

    const restToken = state.sessions.holdBatch(batch2);
    const restAfterMs = state.chaos.randomInt(2000, 6000);
    logSearch({
      outcome: "ok",
      resultCount: flights.length,
      batch1: batch1.length,
      batch2: batch2.length,
      restToken,
      restAfterMs,
    });
    await reply.send({
      flights: batch1.map(publicFlight),
      pending: true,
      restToken,
      restAfterMs,
    });
  });

  /** Second half of a T4 split. Counted only as an `any` occurrence so a
   * `{"on": "search", "nth": N}` rule keeps meaning "the Nth search". */
  app.post("/api/search/rest", async (request, reply) => {
    const parsed = RestBodySchema.safeParse(request.body);
    if (!parsed.success) {
      state.eventLog.log("api.search.rest", { outcome: "invalid_request" });
      await reply.code(400).send({ error: "invalid_request" });
      return;
    }
    await beginRequest(state, "any");
    const batch = state.sessions.takeBatch(parsed.data.restToken);
    if (!batch) {
      state.eventLog.log("api.search.rest", {
        restToken: parsed.data.restToken,
        outcome: "unknown_token",
      });
      await reply.code(404).send({ error: "unknown_rest_token" });
      return;
    }
    state.eventLog.log("api.search.rest", {
      restToken: parsed.data.restToken,
      outcome: "ok",
      resultCount: batch.length,
    });
    await reply.send({ flights: batch.map(publicFlight) });
  });

  /** T6: "Your session is being verified..." — a seeded 2-8s stall the
   * FIRST time a browser session passes between select and book. */
  app.post("/api/verify-session", async (request, reply) => {
    const sessionId = sessionOf(request);
    const session = state.sessions.ordinal(sessionId);
    await beginRequest(state, "any");

    if (!state.chaos.trapEnabled("T6") || !sessionId) {
      state.eventLog.log("api.verify_session", { session, outcome: "skipped", waitedMs: 0 });
      await reply.send({ verified: true, waitedMs: 0, first: false });
      return;
    }

    const first = state.sessions.claimVerification(sessionId);
    if (!first) {
      state.eventLog.log("api.verify_session", { session, outcome: "already_verified", waitedMs: 0 });
      await reply.send({ verified: true, waitedMs: 0, first: false });
      return;
    }

    const params = state.chaos.trapParams.T6;
    const waitedMs = state.chaos.randomInt(params?.minMs ?? 2000, params?.maxMs ?? 8000);
    state.eventLog.log("api.verify_session", { session, outcome: "verifying", waitedMs });
    await state.timers.sleep(waitedMs);
    await reply.send({ verified: true, waitedMs, first: true });
  });

  /** V1 reprice lands here: the book page's fare fetch. The quote is
   * remembered per session+flight+date so `POST /api/book` charges the
   * price the page actually showed. */
  app.get("/api/fare", async (request, reply) => {
    const parsed = FareQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      state.eventLog.log("api.fare", { outcome: "invalid_request" });
      await reply.code(400).send({ error: "invalid_request" });
      return;
    }
    const { flightId, date, passengers } = parsed.data;
    const sessionId = sessionOf(request);
    const session = state.sessions.ordinal(sessionId);
    await beginRequest(state, "fare");

    const flight = findFlight(state.config.universeSeed, flightId, date);
    if (!flight) {
      state.eventLog.log("api.fare", { flightId, date, session, outcome: "unknown_flight" });
      await reply.code(404).send({ error: "unknown_flight" });
      return;
    }

    let farePerPax = flight.priceEur;
    let previousFarePerPax: number | undefined;
    const reprice = state.chaos.matchReprice();
    if (reprice) {
      previousFarePerPax = farePerPax;
      farePerPax = round2(farePerPax * (1 + reprice.action.factorPct / 100));
      logApplied(state, "fare", reprice, {
        flightId,
        date,
        previousFarePerPax,
        farePerPax,
      });
    }

    state.sessions.recordQuote(state.sessions.quoteKey(sessionId, flightId, date), farePerPax);
    state.eventLog.log("api.fare", {
      flightId,
      date,
      passengers,
      session,
      outcome: "ok",
      farePerPax,
      ...(previousFarePerPax !== undefined ? { previousFarePerPax } : {}),
    });

    await reply.send({
      flight: publicFlight(flight),
      farePerPax,
      total: round2(farePerPax * passengers),
      currency: "EUR",
      repriced: previousFarePerPax !== undefined,
      ...(previousFarePerPax !== undefined ? { previousFarePerPax } : {}),
    });
  });

  app.post("/api/book", async (request, reply) => {
    const parsed = BookBodySchema.safeParse(request.body);
    if (!parsed.success) {
      state.eventLog.log("api.book", { outcome: "invalid_request" });
      await reply.code(400).send({ error: "invalid_request", issues: parsed.error.issues });
      return;
    }
    const body = parsed.data;
    const sessionId = sessionOf(request);
    const session = state.sessions.ordinal(sessionId);
    const actions = await beginRequest(state, "book");

    const flight = findFlight(state.config.universeSeed, body.flightId, body.date);
    if (!flight) {
      state.eventLog.log("api.book", {
        flightId: body.flightId,
        date: body.date,
        session,
        outcome: "unknown_flight",
      });
      await reply.code(404).send({ error: "unknown_flight" });
      return;
    }

    // V2 wins over V4: a sold-out flight never produces a booking.
    const soldOut = findAction(actions, "sold-out");
    if (soldOut) {
      logApplied(state, "book", soldOut, { flightId: body.flightId, date: body.date });
      state.eventLog.log("api.book", {
        flightId: body.flightId,
        date: body.date,
        passengers: body.passengers,
        session,
        outcome: "sold_out",
      });
      await reply.code(409).send({ error: "sold_out" });
      return;
    }

    // Ground truth is the quote the book page was shown (post-V1), not
    // whatever the client echoes back.
    const quote = state.sessions.quote(state.sessions.quoteKey(sessionId, body.flightId, body.date));
    const farePerPax = quote ?? flight.priceEur;

    const reference = state.bookings.mintReference(() => state.chaos.random());
    const booking = state.bookings.create(reference, {
      flightId: flight.flightId,
      flightNumber: flight.flightNumber,
      origin: flight.origin,
      destination: flight.destination,
      date: flight.date,
      departureTimeLocal: flight.departureTimeLocal,
      arrivalTimeLocal: flight.arrivalTimeLocal,
      passengers: body.passengers,
      passengerNames: body.passengerNames,
      contact: body.contact,
      email: body.email,
      farePerPax,
    });

    // V4: the booking EXISTS, the caller sees an error. Deliberately
    // ambiguous — the log records both halves.
    const errorAfterCreate = findAction(actions, "error-after-create");
    if (errorAfterCreate) {
      logApplied(state, "book", errorAfterCreate, {
        reference: booking.reference,
        status: errorAfterCreate.action.status,
      });
      state.eventLog.log("api.book", {
        flightId: body.flightId,
        date: body.date,
        passengers: body.passengers,
        session,
        outcome: "created_then_error",
        reference: booking.reference,
        farePaid: booking.farePaid,
        status: errorAfterCreate.action.status,
      });
      // The booking really was created, so a real confirmation email goes
      // out even though the caller sees an error.
      queueBookingEmail(state, booking, "created");
      await reply.code(errorAfterCreate.action.status).send({ error: "booking_failed" });
      return;
    }

    state.eventLog.log("api.book", {
      flightId: body.flightId,
      date: body.date,
      passengers: body.passengers,
      session,
      outcome: "created",
      reference: booking.reference,
      farePaid: booking.farePaid,
    });
    queueBookingEmail(state, booking, "created");
    await reply.code(201).send({ booking });
  });

  app.get("/api/booking/:reference", async (request, reply) => {
    const { reference } = request.params as { reference: string };
    const session = state.sessions.ordinal(sessionOf(request));
    await beginRequest(state, "manage");

    const booking = state.bookings.get(reference);
    if (!booking) {
      state.eventLog.log("api.booking.get", { reference, session, outcome: "not_found" });
      await reply.code(404).send({ error: "not_found" });
      return;
    }
    state.eventLog.log("api.booking.get", {
      reference,
      session,
      outcome: "ok",
      status: booking.status,
    });
    await reply.send({ booking });
  });

  app.post("/api/booking/:reference/reschedule", async (request, reply) => {
    const { reference } = request.params as { reference: string };
    const parsed = RescheduleBodySchema.safeParse(request.body);
    const sessionId = sessionOf(request);
    const session = state.sessions.ordinal(sessionId);
    await beginRequest(state, "manage");

    if (!parsed.success) {
      state.eventLog.log("api.booking.reschedule", { reference, session, outcome: "invalid_request" });
      await reply.code(400).send({ error: "invalid_request" });
      return;
    }

    const booking = state.bookings.get(reference);
    if (!booking) {
      state.eventLog.log("api.booking.reschedule", { reference, session, outcome: "not_found" });
      await reply.code(404).send({ error: "not_found" });
      return;
    }
    if (booking.status !== "confirmed") {
      state.eventLog.log("api.booking.reschedule", {
        reference,
        session,
        outcome: "not_confirmed",
        status: booking.status,
      });
      await reply.code(409).send({ error: "not_confirmed" });
      return;
    }

    const flight = findFlight(state.config.universeSeed, parsed.data.flightId, parsed.data.date);
    if (!flight) {
      state.eventLog.log("api.booking.reschedule", {
        reference,
        session,
        outcome: "unknown_flight",
        flightId: parsed.data.flightId,
      });
      await reply.code(404).send({ error: "unknown_flight" });
      return;
    }

    const quote = state.sessions.quote(
      state.sessions.quoteKey(sessionId, flight.flightId, flight.date),
    );
    const updated = state.bookings.reschedule(reference, {
      flightId: flight.flightId,
      flightNumber: flight.flightNumber,
      date: flight.date,
      departureTimeLocal: flight.departureTimeLocal,
      arrivalTimeLocal: flight.arrivalTimeLocal,
      farePerPax: quote ?? flight.priceEur,
    })!;

    state.eventLog.log("api.booking.reschedule", {
      reference,
      session,
      outcome: "rescheduled",
      flightId: flight.flightId,
      date: flight.date,
      farePaid: updated.farePaid,
    });
    queueBookingEmail(state, updated, "rescheduled");
    await reply.send({ booking: updated });
  });

  app.post("/api/booking/:reference/cancel", async (request, reply) => {
    const { reference } = request.params as { reference: string };
    const session = state.sessions.ordinal(sessionOf(request));
    await beginRequest(state, "manage");

    const booking = state.bookings.get(reference);
    if (!booking) {
      state.eventLog.log("api.booking.cancel", { reference, session, outcome: "not_found" });
      await reply.code(404).send({ error: "not_found" });
      return;
    }
    if (booking.status !== "confirmed") {
      state.eventLog.log("api.booking.cancel", {
        reference,
        session,
        outcome: "already_cancelled",
      });
      await reply.code(409).send({ error: "already_cancelled" });
      return;
    }

    const refundEur = booking.farePaid;
    const cancelled = state.bookings.cancel(reference)!;
    state.eventLog.log("api.booking.cancel", {
      reference,
      session,
      outcome: "cancelled",
      refundEur,
    });
    queueBookingEmail(state, cancelled, "cancelled");
    await reply.send({ booking: cancelled, refundEur });
  });
}

/**
 * T4: hold part of the result set back for a second, later batch, always
 * including the strictly-cheapest flight — the trap is that a client
 * which reads the first batch and stops never sees the cheapest fare.
 * Batch 1 is never empty, so the page always shows something first.
 */
function splitIntoBatches(
  state: JankairState,
  flights: Flight[],
): { batch1: Flight[]; batch2: Flight[] } {
  if (!state.chaos.trapEnabled("T4") || flights.length < 2) {
    return { batch1: flights, batch2: [] };
  }

  const held = new Set<number>([cheapestIndex(flights)]);
  const extras = flights.length >= 4 ? state.chaos.randomInt(0, 1) : 0;
  for (let i = 0; i < extras; i++) {
    const pool = flights.map((_, index) => index).filter((index) => !held.has(index));
    if (pool.length <= 1) break;
    held.add(pool[state.chaos.randomInt(0, pool.length - 1)]!);
  }

  return {
    batch1: flights.filter((_, index) => !held.has(index)),
    batch2: flights.filter((_, index) => held.has(index)),
  };
}
