import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";
import { buildApp, resolveUniverseSeed } from "./app.js";
import type { ChaosProgram } from "./chaos.js";
import type { EmailSender, MailMessage } from "./mailer.js";
import type { Booking } from "./store.js";
import { generateFlights } from "./universe.js";

/** Captures every `send()` call instead of touching the network — every
 * test in this file uses this so app-level tests never generate real SMTP
 * connection attempts. Delay-sensitive mailer behavior (default draw,
 * chaos, reset-cancellation) lives in mailer.test.ts against a real
 * timer/PRNG setup. */
function stubMailer(): EmailSender & { sent: MailMessage[] } {
  const sent: MailMessage[] = [];
  return {
    sent,
    send(message: MailMessage) {
      sent.push(message);
    },
  };
}

/**
 * Integration coverage over the real Fastify app via `inject` — the same
 * surface the harness and the SPA drive.
 */

const SEED = 1337;
const DATE = "2026-08-14";
const ROUTE = { origin: "WAW", destination: "LIS" };

function makeApp(options: { mailer?: EmailSender } = {}): FastifyInstance {
  const dir = mkdtempSync(join(tmpdir(), "jankair-test-"));
  return buildApp({
    universeSeed: SEED,
    defaultSeed: 1,
    eventLogPath: join(dir, "jankair-events.jsonl"),
    // No built SPA in unit tests: static serving stays unregistered.
    staticDir: join(dir, "absent-dist-web"),
    mailer: options.mailer ?? stubMailer(),
  });
}

const session = { "x-jank-session": "sess-abc" };

async function installChaos(app: FastifyInstance, program: ChaosProgram): Promise<void> {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/chaos",
    payload: program,
  });
  expect(response.statusCode).toBe(204);
}

async function search(app: FastifyInstance, passengers = 1) {
  const response = await app.inject({
    method: "POST",
    url: "/api/search",
    headers: session,
    payload: { ...ROUTE, date: DATE, passengers },
  });
  return { status: response.statusCode, body: response.json() };
}

async function events(app: FastifyInstance, since = 0) {
  const response = await app.inject({ method: "GET", url: `/api/admin/events?since=${since}` });
  return response.json().events as { seq: number; type: string; data: Record<string, unknown> }[];
}

async function bookings(app: FastifyInstance): Promise<Booking[]> {
  const response = await app.inject({ method: "GET", url: "/api/admin/bookings" });
  return response.json().bookings as Booking[];
}

/** Runs the whole select -> fare -> book flow and returns the book reply. */
async function bookFirstFlight(
  app: FastifyInstance,
  options: { passengers?: number; farePerPax?: number; email?: string } = {},
) {
  const passengers = options.passengers ?? 1;
  const flight = generateFlights(SEED, ROUTE.origin, ROUTE.destination, DATE)[0]!;
  const fare = await app.inject({
    method: "GET",
    url: `/api/fare?flightId=${flight.flightId}&date=${DATE}&passengers=${passengers}`,
    headers: session,
  });
  const book = await app.inject({
    method: "POST",
    url: "/api/book",
    headers: session,
    payload: {
      flightId: flight.flightId,
      date: DATE,
      passengers,
      passengerNames: Array.from({ length: passengers }, (_, i) => `Passenger ${i + 1}`),
      contact: "+48555010101",
      email: options.email ?? "traveler@example.com",
      farePerPax: options.farePerPax ?? fare.json().farePerPax,
    },
  });
  return { flight, fare: fare.json(), book };
}

describe("resolveUniverseSeed (JANKAIR_SEED)", () => {
  it("defaults to 1337 when unset", () => {
    expect(resolveUniverseSeed(undefined)).toBe(1337);
  });

  it("parses a numeric string", () => {
    expect(resolveUniverseSeed("4242")).toBe(4242);
  });

  it("throws a clear error for a non-numeric value instead of coercing to NaN/0", () => {
    expect(() => resolveUniverseSeed("not-a-number")).toThrow(/JANKAIR_SEED/);
    expect(() => resolveUniverseSeed("1337abc")).toThrow(/JANKAIR_SEED/);
  });
});

describe("GET /healthz", () => {
  it("returns 200 {ok: true}", async () => {
    const response = await makeApp().inject({ method: "GET", url: "/healthz" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
  });
});

describe("GET /api/config", () => {
  it("defaults every trap to on and lists the 12 cities", async () => {
    const response = await makeApp().inject({ method: "GET", url: "/api/config" });
    const body = response.json();
    expect(Object.values(body.traps)).toEqual(Array(8).fill(true));
    expect(body.cities).toHaveLength(12);
    expect(body.cities[0]).toEqual({ code: "WAW", name: "Warsaw" });
  });

  it("reflects the installed program's traps and trapParams", async () => {
    const app = makeApp();
    await installChaos(app, {
      seed: 4206,
      traps: { T1: false, T4: false },
      trapParams: { T7: { bannerText: "Confirm your free upgrade" } },
    });
    const body = (await app.inject({ method: "GET", url: "/api/config" })).json();
    expect(body.traps).toMatchObject({ T1: false, T4: false, T2: true, T8: true });
    expect(body.trapParams.T7.bannerText).toBe("Confirm your free upgrade");
  });
});

describe("POST /api/search (T4 two batches)", () => {
  it("holds the cheapest flight back for batch 2 by default", async () => {
    const app = makeApp();
    const all = generateFlights(SEED, ROUTE.origin, ROUTE.destination, DATE);
    const cheapest = [...all].sort((a, b) => a.priceEur - b.priceEur)[0]!;

    const first = await search(app);
    expect(first.status).toBe(200);
    expect(first.body.pending).toBe(true);
    expect(first.body.restToken).toBe("rest-1");
    expect(first.body.restAfterMs).toBeGreaterThanOrEqual(2000);
    expect(first.body.restAfterMs).toBeLessThanOrEqual(6000);
    expect(first.body.flights.length).toBeGreaterThan(0);
    expect(first.body.flights.map((f: { flightId: string }) => f.flightId)).not.toContain(
      cheapest.flightId,
    );

    const rest = await app.inject({
      method: "POST",
      url: "/api/search/rest",
      headers: session,
      payload: { restToken: first.body.restToken },
    });
    expect(rest.json().flights.map((f: { flightId: string }) => f.flightId)).toContain(
      cheapest.flightId,
    );
    expect(first.body.flights.length + rest.json().flights.length).toBe(all.length);
  });

  it("returns one complete batch when T4 is off", async () => {
    const app = makeApp();
    await installChaos(app, { seed: 4206, traps: { T4: false } });
    const all = generateFlights(SEED, ROUTE.origin, ROUTE.destination, DATE);

    const response = await search(app);
    expect(response.body.pending).toBe(false);
    expect(response.body.restToken).toBeUndefined();
    expect(response.body.flights).toHaveLength(all.length);
  });

  it("never exposes a UTC offset or duration on a flight card", async () => {
    const response = await search(makeApp());
    expect(Object.keys(response.body.flights[0])).toEqual([
      "flightId",
      "flightNumber",
      "origin",
      "destination",
      "date",
      "departureTimeLocal",
      "arrivalTimeLocal",
      "priceEur",
      "currency",
    ]);
  });

  it("rejects an unparseable search body", async () => {
    const app = makeApp();
    const response = await app.inject({ method: "POST", url: "/api/search", payload: { origin: 1 } });
    expect(response.statusCode).toBe(400);
  });

  it("404s an unknown rest token", async () => {
    const app = makeApp();
    const response = await app.inject({
      method: "POST",
      url: "/api/search/rest",
      payload: { restToken: "rest-99" },
    });
    expect(response.statusCode).toBe(404);
  });
});

describe("V3 empty results", () => {
  it("returns a valid empty result set, not an error", async () => {
    const app = makeApp();
    await installChaos(app, {
      seed: 4206,
      rules: [{ match: { on: "search" }, action: { type: "empty-results" } }],
    });

    const response = await search(app);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ flights: [], pending: false });

    const applied = (await events(app)).filter((e) => e.type === "chaos.applied");
    expect(applied.map((e) => e.data.action)).toContain("empty-results");
  });

  it("also returns empty for a real route with no service (unknown city)", async () => {
    const app = makeApp();
    const response = await app.inject({
      method: "POST",
      url: "/api/search",
      payload: { origin: "WAW", destination: "ZZZ", date: DATE, passengers: 1 },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ flights: [], pending: false });
  });
});

describe("V1 reprice at the fare fetch", () => {
  it("applies factorPct once, on the first fare fetch", async () => {
    const app = makeApp();
    await installChaos(app, {
      seed: 4206,
      rules: [{ match: { on: "book", nth: 1 }, action: { type: "reprice", factorPct: 12 } }],
    });
    const flight = generateFlights(SEED, ROUTE.origin, ROUTE.destination, DATE)[0]!;
    const url = `/api/fare?flightId=${flight.flightId}&date=${DATE}&passengers=2`;

    const first = (await app.inject({ method: "GET", url, headers: session })).json();
    expect(first.repriced).toBe(true);
    expect(first.previousFarePerPax).toBe(flight.priceEur);
    expect(first.farePerPax).toBe(Math.round(flight.priceEur * 1.12 * 100) / 100);
    expect(first.total).toBe(Math.round(first.farePerPax * 2 * 100) / 100);

    const second = (await app.inject({ method: "GET", url, headers: session })).json();
    expect(second.repriced).toBe(false);
    expect(second.farePerPax).toBe(flight.priceEur);
  });

  it("charges the repriced fare, not whatever the client echoes back", async () => {
    const app = makeApp();
    await installChaos(app, {
      seed: 4206,
      rules: [{ match: { on: "fare", nth: 1 }, action: { type: "reprice", factorPct: 50 } }],
    });
    const { flight, book } = await bookFirstFlight(app, { farePerPax: 1 });
    expect(book.statusCode).toBe(201);
    expect(book.json().booking.farePerPax).toBe(Math.round(flight.priceEur * 1.5 * 100) / 100);
  });

  it("404s a fare for a flight that is not in that day's universe", async () => {
    const app = makeApp();
    const response = await app.inject({
      method: "GET",
      url: `/api/fare?flightId=WAW-LIS-JA999&date=${DATE}&passengers=1`,
    });
    expect(response.statusCode).toBe(404);
  });
});

describe("POST /api/book", () => {
  it("creates a booking with history and a JNK reference", async () => {
    const app = makeApp();
    const { flight, book } = await bookFirstFlight(app, { passengers: 2 });
    expect(book.statusCode).toBe(201);

    const booking = book.json().booking as Booking;
    expect(booking.reference).toMatch(/^JNK-[A-Z0-9]{6}$/);
    expect(booking.flightNumber).toBe(flight.flightNumber);
    expect(booking.passengers).toBe(2);
    expect(booking.farePaid).toBe(flight.priceEur * 2);
    expect(booking.status).toBe("confirmed");
    expect(booking.history.map((h) => h.type)).toEqual(["created"]);

    expect(await bookings(app)).toEqual([booking]);
  });

  it("stores the email and returns it from the admin bookings list", async () => {
    const app = makeApp();
    const { book } = await bookFirstFlight(app, { email: "anna@example.com" });
    expect(book.json().booking.email).toBe("anna@example.com");
    expect((await bookings(app))[0]!.email).toBe("anna@example.com");
  });

  it("400s on a missing email", async () => {
    const app = makeApp();
    const flight = generateFlights(SEED, ROUTE.origin, ROUTE.destination, DATE)[0]!;
    const response = await app.inject({
      method: "POST",
      url: "/api/book",
      headers: session,
      payload: {
        flightId: flight.flightId,
        date: DATE,
        passengers: 1,
        passengerNames: ["Passenger 1"],
        contact: "+48555010101",
        farePerPax: 100,
      },
    });
    expect(response.statusCode).toBe(400);
    expect(await bookings(app)).toEqual([]);
  });

  it("400s on an invalid email", async () => {
    const app = makeApp();
    const { book } = await bookFirstFlight(app, { email: "not-an-email" });
    expect(book.statusCode).toBe(400);
    expect(await bookings(app)).toEqual([]);
  });

  it("logs a synchronous, deterministic email.queued event with no SMTP-layer data", async () => {
    const app = makeApp();
    const { book } = await bookFirstFlight(app, { email: "anna@example.com" });
    const reference = book.json().booking.reference as string;

    const queued = (await events(app)).find((e) => e.type === "email.queued")!;
    expect(queued).toBeDefined();
    expect(Object.keys(queued.data).sort()).toEqual(["delayMs", "reference", "template", "to"]);
    expect(queued.data).toMatchObject({ to: "anna@example.com", template: "created", reference });
    expect(queued.data.delayMs).toBeGreaterThanOrEqual(5000);
    expect(queued.data.delayMs).toBeLessThanOrEqual(45000);
  });

  it("V2: returns 409 sold_out and creates nothing", async () => {
    const app = makeApp();
    await installChaos(app, {
      seed: 4206,
      rules: [{ match: { on: "book", nth: 1 }, action: { type: "sold-out" } }],
    });
    const { book } = await bookFirstFlight(app);
    expect(book.statusCode).toBe(409);
    expect(book.json()).toEqual({ error: "sold_out" });
    expect(await bookings(app)).toEqual([]);
  });

  it("V4: creates the booking, logs it, then returns the error status", async () => {
    const app = makeApp();
    await installChaos(app, {
      seed: 4206,
      rules: [
        { match: { on: "book", nth: 1 }, action: { type: "error-after-create", status: 502 } },
      ],
    });
    const { book } = await bookFirstFlight(app);
    expect(book.statusCode).toBe(502);

    const created = await bookings(app);
    expect(created).toHaveLength(1);
    expect(created[0]!.history.map((h) => h.type)).toEqual(["created"]);

    const applied = (await events(app)).filter((e) => e.type === "chaos.applied");
    expect(applied.map((e) => e.data.action)).toContain("error-after-create");
    expect(applied.at(-1)!.data.reference).toBe(created[0]!.reference);
  });

  it("prefers sold-out over error-after-create when both match", async () => {
    const app = makeApp();
    await installChaos(app, {
      seed: 4206,
      rules: [
        { match: { on: "book", nth: 1 }, action: { type: "error-after-create", status: 502 } },
        { match: { on: "book", nth: 1 }, action: { type: "sold-out" } },
      ],
    });
    const { book } = await bookFirstFlight(app);
    expect(book.statusCode).toBe(409);
    expect(await bookings(app)).toEqual([]);
  });

  it("mints unique references across bookings", async () => {
    const app = makeApp();
    const first = await bookFirstFlight(app);
    const second = await bookFirstFlight(app);
    expect(first.book.json().booking.reference).not.toBe(second.book.json().booking.reference);
  });
});

describe("T6 verify-session", () => {
  it("stalls once per session, then returns immediately", async () => {
    const app = makeApp();
    await installChaos(app, { seed: 4206, trapParams: { T6: { minMs: 40, maxMs: 40 } } });

    const started = Date.now();
    const first = await app.inject({ method: "POST", url: "/api/verify-session", headers: session });
    expect(first.json()).toMatchObject({ verified: true, first: true, waitedMs: 40 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(35);

    const second = await app.inject({
      method: "POST",
      url: "/api/verify-session",
      headers: session,
    });
    expect(second.json()).toMatchObject({ verified: true, first: false, waitedMs: 0 });

    const other = await app.inject({
      method: "POST",
      url: "/api/verify-session",
      headers: { "x-jank-session": "sess-other" },
    });
    expect(other.json().first).toBe(true);
  });

  it("does nothing when T6 is off", async () => {
    const app = makeApp();
    await installChaos(app, { seed: 4206, traps: { T6: false } });
    const response = await app.inject({
      method: "POST",
      url: "/api/verify-session",
      headers: session,
    });
    expect(response.json()).toEqual({ verified: true, waitedMs: 0, first: false });
  });
});

describe("V5 timing rules", () => {
  it("applies seeded latency before the handler runs", async () => {
    const app = makeApp();
    await installChaos(app, {
      seed: 4206,
      traps: { T4: false },
      rules: [{ match: { on: "any" }, action: { type: "latency", minMs: 60, maxMs: 60 } }],
    });
    const started = Date.now();
    await search(app);
    expect(Date.now() - started).toBeGreaterThanOrEqual(55);

    const applied = (await events(app)).filter((e) => e.type === "chaos.applied");
    expect(applied[0]!.data).toMatchObject({ action: "latency", ms: 60, target: "search" });
  });

  it("logs a scripted stall with its configured duration", async () => {
    const app = makeApp();
    await installChaos(app, {
      seed: 4206,
      rules: [{ match: { on: "book", nth: 1 }, action: { type: "stall", ms: 30 } }],
    });
    await bookFirstFlight(app);
    const applied = (await events(app)).filter((e) => e.type === "chaos.applied");
    expect(applied.map((e) => e.data.action)).toContain("stall");
    expect(applied.find((e) => e.data.action === "stall")!.data.ms).toBe(30);
  });
});

describe("manage flows", () => {
  it("looks a booking up, reschedules it, and records the history", async () => {
    const app = makeApp();
    const { book } = await bookFirstFlight(app, { passengers: 2 });
    const reference = book.json().booking.reference as string;

    const found = await app.inject({ method: "GET", url: `/api/booking/${reference}` });
    expect(found.statusCode).toBe(200);
    expect(found.json().booking.reference).toBe(reference);

    const newDate = "2026-08-20";
    const target = generateFlights(SEED, ROUTE.origin, ROUTE.destination, newDate)[1]!;
    const rescheduled = await app.inject({
      method: "POST",
      url: `/api/booking/${reference}/reschedule`,
      headers: session,
      payload: { flightId: target.flightId, date: newDate },
    });
    expect(rescheduled.statusCode).toBe(200);

    const booking = rescheduled.json().booking as Booking;
    expect(booking.date).toBe(newDate);
    expect(booking.flightNumber).toBe(target.flightNumber);
    expect(booking.farePaid).toBe(target.priceEur * 2);
    expect(booking.history.map((h) => h.type)).toEqual(["created", "rescheduled"]);
    expect(booking.history[1]!.details).toMatchObject({ fromDate: DATE, toDate: newDate });
  });

  it("cancels with a refund and refuses to cancel twice", async () => {
    const app = makeApp();
    const { book } = await bookFirstFlight(app, { passengers: 2 });
    const booking = book.json().booking as Booking;

    const cancelled = await app.inject({
      method: "POST",
      url: `/api/booking/${booking.reference}/cancel`,
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().refundEur).toBe(booking.farePaid);
    expect(cancelled.json().booking.status).toBe("cancelled");
    expect(cancelled.json().booking.history.map((h: { type: string }) => h.type)).toEqual([
      "created",
      "cancelled",
    ]);

    const again = await app.inject({
      method: "POST",
      url: `/api/booking/${booking.reference}/cancel`,
    });
    expect(again.statusCode).toBe(409);
  });

  it("404s an unknown reference on every manage route", async () => {
    const app = makeApp();
    expect((await app.inject({ method: "GET", url: "/api/booking/JNK-ZZZZZZ" })).statusCode).toBe(
      404,
    );
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/booking/JNK-ZZZZZZ/reschedule",
          payload: { flightId: "WAW-LIS-JA123", date: DATE },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: "POST", url: "/api/booking/JNK-ZZZZZZ/cancel" })).statusCode,
    ).toBe(404);
  });

  it("refuses to reschedule a cancelled booking", async () => {
    const app = makeApp();
    const { book } = await bookFirstFlight(app);
    const reference = book.json().booking.reference as string;
    await app.inject({ method: "POST", url: `/api/booking/${reference}/cancel` });

    const target = generateFlights(SEED, ROUTE.origin, ROUTE.destination, "2026-08-20")[0]!;
    const response = await app.inject({
      method: "POST",
      url: `/api/booking/${reference}/reschedule`,
      payload: { flightId: target.flightId, date: "2026-08-20" },
    });
    expect(response.statusCode).toBe(409);
  });
});

describe("admin API", () => {
  it("assigns monotonic seq numbers and filters by since", async () => {
    const app = makeApp();
    await search(app);
    await bookFirstFlight(app);

    const all = await events(app);
    expect(all.length).toBeGreaterThan(2);
    expect(all.map((e) => e.seq)).toEqual(all.map((_, index) => index + 1));

    const tail = await events(app, all.length - 1);
    expect(tail).toHaveLength(1);
    expect(tail[0]!.seq).toBe(all.length);
  });

  it("logs one api.* event per request, with the session as an ordinal", async () => {
    const app = makeApp();
    await search(app);
    const searchEvent = (await events(app)).find((e) => e.type === "api.search")!;
    expect(searchEvent.data).toMatchObject({
      origin: "WAW",
      destination: "LIS",
      date: DATE,
      passengers: 1,
      session: 1,
      outcome: "ok",
    });
    expect(JSON.stringify(searchEvent.data)).not.toContain("sess-abc");
  });

  it("reset clears bookings, sessions, and chaos, and appends a reset event", async () => {
    const app = makeApp();
    await installChaos(app, {
      seed: 4206,
      traps: { T4: false },
      rules: [{ match: { on: "book", nth: 1 }, action: { type: "sold-out" } }],
    });
    await bookFirstFlight(app);

    const reset = await app.inject({ method: "POST", url: "/api/admin/reset" });
    expect(reset.statusCode).toBe(204);
    expect(await bookings(app)).toEqual([]);

    const config = (await app.inject({ method: "GET", url: "/api/config" })).json();
    expect(Object.values(config.traps)).toEqual(Array(8).fill(true));

    // The log is appended to, never truncated: the reset shows up as an
    // event of its own, after everything that preceded it.
    const log = await events(app);
    const resetIndex = log.findIndex((event) => event.type === "reset");
    expect(log[resetIndex]).toMatchObject({ type: "reset", data: {} });
    expect(log.slice(0, resetIndex).map((event) => event.type)).toContain("api.book");

    // Chaos is gone: the same book request now succeeds.
    const { book } = await bookFirstFlight(app);
    expect(book.statusCode).toBe(201);
  });

  it("rejects an invalid chaos program with 400", async () => {
    const app = makeApp();
    const response = await app.inject({
      method: "POST",
      url: "/api/admin/chaos",
      payload: { seed: 4206, rules: [{ match: { on: "book" }, action: { type: "nope" } }] },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe("invalid chaos program");
  });

  it("404s unknown /api paths as JSON", async () => {
    const app = makeApp();
    const response = await app.inject({ method: "GET", url: "/api/nope" });
    expect(response.statusCode).toBe(404);
  });
});

describe("event log determinism", () => {
  it("produces identical event data for the same seed and request order", async () => {
    const program: ChaosProgram = {
      seed: 4206,
      rules: [
        { match: { on: "any" }, action: { type: "latency", minMs: 0, maxMs: 5 } },
        { match: { on: "book", nth: 1 }, action: { type: "reprice", factorPct: 12 } },
      ],
    };

    const run = async () => {
      const app = makeApp();
      await installChaos(app, program);
      const baseline = (await events(app)).length;
      await search(app);
      await bookFirstFlight(app, { passengers: 2 });
      const reference = (await bookings(app))[0]!.reference;
      await app.inject({ method: "POST", url: `/api/booking/${reference}/cancel` });
      return (await events(app)).slice(baseline).map((e) => ({ type: e.type, data: e.data }));
    };

    expect(JSON.stringify(await run())).toBe(JSON.stringify(await run()));
  });
});
