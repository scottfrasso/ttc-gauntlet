import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "@gauntlet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChaosEngine, type ChaosProgram } from "./chaos.js";
import { Mailer, queueBookingEmail, type MailMessage, type MailerState } from "./mailer.js";
import { TimerRegistry } from "./timers.js";
import type { Booking } from "./store.js";

/**
 * Unit coverage for the email chaos matcher, the default seeded delay
 * draw, reset-cancellation, and mailer fail-soft behavior. Deliberately
 * built against a minimal `MailerState` (chaos/eventLog/timers/mailer)
 * rather than a whole Fastify app — see mailer.ts's `MailerState` type —
 * so these stay fast and free of any real SMTP connection.
 */

function makeBooking(overrides: Partial<Booking> = {}): Booking {
  return {
    reference: "JNK-A1B2C3",
    flightId: "WAW-LIS-JA123",
    flightNumber: "JA123",
    origin: "WAW",
    destination: "LIS",
    date: "2026-08-14",
    departureTimeLocal: "07:35",
    arrivalTimeLocal: "10:05",
    passengers: 1,
    passengerNames: ["Anna Kowalska"],
    contact: "+48555010101",
    email: "anna@example.com",
    farePerPax: 129,
    farePaid: 129,
    currency: "EUR",
    status: "confirmed",
    history: [],
    ...overrides,
  };
}

function stubMailer(): { sent: MailMessage[]; send(message: MailMessage): void } {
  const sent: MailMessage[] = [];
  return { sent, send: (message) => sent.push(message) };
}

function makeState(program?: ChaosProgram): MailerState & { eventLog: EventLog } {
  const dir = mkdtempSync(join(tmpdir(), "jankair-mailer-test-"));
  const chaos = new ChaosEngine(1);
  if (program) chaos.install(program);
  return {
    chaos,
    eventLog: new EventLog(join(dir, "events.jsonl")),
    timers: new TimerRegistry(),
    mailer: stubMailer(),
  };
}

function queuedEvents(state: MailerState & { eventLog: EventLog }) {
  return state.eventLog.since(0);
}

describe("email chaos matcher (matchEmail)", () => {
  it("draws the default 5000-45000ms range with no chaos program", () => {
    const state = makeState();
    queueBookingEmail(state, makeBooking(), "created");
    const queued = queuedEvents(state).find((e) => e.type === "email.queued")!;
    expect(queued.data.delayMs).toBeGreaterThanOrEqual(5000);
    expect(queued.data.delayMs).toBeLessThanOrEqual(45000);
    // Nothing from the SMTP layer, and no rule fired.
    expect(Object.keys(queued.data).sort()).toEqual(["delayMs", "reference", "template", "to"]);
    expect(queuedEvents(state).some((e) => e.type === "chaos.applied")).toBe(false);
  });

  it("overrides the draw range with a `delay` rule and logs chaos.applied", () => {
    const state = makeState({
      seed: 4206,
      rules: [{ match: { on: "email" }, action: { type: "delay", minMs: 100, maxMs: 100 } }],
    });
    queueBookingEmail(state, makeBooking(), "created");

    const queued = queuedEvents(state).find((e) => e.type === "email.queued")!;
    expect(queued.data.delayMs).toBe(100);

    const applied = queuedEvents(state).find((e) => e.type === "chaos.applied")!;
    expect(applied.data).toMatchObject({ action: "delay", target: "email", delayMs: 100 });
  });

  it("`nth` semantics: a rule only fires on its matching occurrence, counted per-email not per-request", () => {
    const state = makeState({
      seed: 4206,
      rules: [{ match: { on: "email", nth: 2 }, action: { type: "drop" } }],
    });
    queueBookingEmail(state, makeBooking(), "created"); // 1st email: unaffected
    expect(state.mailer.sent).toHaveLength(0); // nothing sent yet either way (default delay pending)
    queueBookingEmail(state, makeBooking(), "created"); // 2nd email: dropped
    queueBookingEmail(state, makeBooking(), "created"); // 3rd email: unaffected again

    const dropped = queuedEvents(state).filter(
      (e) => e.type === "chaos.applied" && e.data.action === "drop",
    );
    expect(dropped).toHaveLength(1);
    expect(queuedEvents(state).filter((e) => e.type === "email.queued")).toHaveLength(3);
  });

  it("`drop`: the email is never scheduled to send", () => {
    vi.useFakeTimers();
    try {
      const state = makeState({
        seed: 4206,
        rules: [{ match: { on: "email" }, action: { type: "drop" } }],
      });
      queueBookingEmail(state, makeBooking(), "created");
      vi.advanceTimersByTime(50_000);
      expect(state.mailer.sent).toHaveLength(0);

      const applied = queuedEvents(state).find((e) => e.type === "chaos.applied")!;
      expect(applied.data).toMatchObject({ action: "drop", target: "email" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("`duplicate`: sends a second copy delayMs after the first", () => {
    vi.useFakeTimers();
    try {
      const state = makeState({
        seed: 4206,
        rules: [
          { match: { on: "email" }, action: { type: "delay", minMs: 1000, maxMs: 1000 } },
          { match: { on: "email" }, action: { type: "duplicate", delayMs: 2000 } },
        ],
      });
      queueBookingEmail(state, makeBooking(), "created");

      vi.advanceTimersByTime(999);
      expect(state.mailer.sent).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(state.mailer.sent).toHaveLength(1);

      vi.advanceTimersByTime(1999);
      expect(state.mailer.sent).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(state.mailer.sent).toHaveLength(2);
      expect(state.mailer.sent[0]).toEqual(state.mailer.sent[1]);

      const applied = queuedEvents(state).find((e) => e.data.action === "duplicate")!;
      expect(applied.data).toMatchObject({ action: "duplicate", target: "email", delayMs: 2000 });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("default-delay draw determinism", () => {
  it("the same seed and call order draw the same delay sequence", () => {
    const run = () => {
      const state = makeState({ seed: 4206, rules: [] });
      queueBookingEmail(state, makeBooking(), "created");
      queueBookingEmail(state, makeBooking({ reference: "JNK-D4E5F6" }), "rescheduled");
      queueBookingEmail(state, makeBooking({ reference: "JNK-G7H8I9" }), "cancelled");
      return queuedEvents(state)
        .filter((e) => e.type === "email.queued")
        .map((e) => e.data.delayMs);
    };

    expect(run()).toEqual(run());
  });

  it("PRNG draws stay request-ordered: the delay draw does not disturb other seeded draws", () => {
    const state = makeState({ seed: 4206, rules: [] });
    const before = state.chaos.randomInt(0, 1_000_000);
    queueBookingEmail(state, makeBooking(), "created");
    const after = state.chaos.randomInt(0, 1_000_000);

    const replay = makeState({ seed: 4206, rules: [] });
    const beforeReplay = replay.chaos.randomInt(0, 1_000_000);
    queueBookingEmail(replay, makeBooking(), "created");
    const afterReplay = replay.chaos.randomInt(0, 1_000_000);

    expect([before, after]).toEqual([beforeReplay, afterReplay]);
  });
});

describe("reset cancels a pending email send", () => {
  it("timers.cancelAll() (what /api/admin/reset calls) stops a pending default-delay send", () => {
    vi.useFakeTimers();
    try {
      const state = makeState();
      queueBookingEmail(state, makeBooking(), "created");

      state.timers.cancelAll(); // the exact call routes/admin.ts's reset makes
      vi.advanceTimersByTime(60_000);

      expect(state.mailer.sent).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("also cancels the second copy of a pending duplicate", () => {
    vi.useFakeTimers();
    try {
      const state = makeState({
        seed: 4206,
        rules: [
          { match: { on: "email" }, action: { type: "delay", minMs: 10, maxMs: 10 } },
          { match: { on: "email" }, action: { type: "duplicate", delayMs: 5000 } },
        ],
      });
      queueBookingEmail(state, makeBooking(), "created");

      vi.advanceTimersByTime(10); // primary send fires
      expect(state.mailer.sent).toHaveLength(1);

      state.timers.cancelAll();
      vi.advanceTimersByTime(10_000);
      expect(state.mailer.sent).toHaveLength(1); // the duplicate never went out
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Mailer fail-soft", () => {
  let deadPort = 0;

  beforeEach(async () => {
    // Bind then immediately close a TCP port: nothing listens there
    // afterwards, so a connection attempt gets ECONNREFUSED, same shape as
    // "SMTP down" in production.
    deadPort = await new Promise<number>((resolvePort, reject) => {
      const server = createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        server.close(() => resolvePort(port));
      });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("send() to a dead port returns immediately and never throws", () => {
    const mailer = new Mailer({ host: "127.0.0.1", port: deadPort, disabled: false });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const start = Date.now();
    expect(() =>
      mailer.send({ to: "a@example.com", subject: "s", text: "t", html: "<p>t</p>" }),
    ).not.toThrow();
    // Fire-and-forget: send() itself never awaits the network.
    expect(Date.now() - start).toBeLessThan(50);

    errorSpy.mockRestore();
  });

  it("a rejected send is caught internally, not left as an unhandled rejection", async () => {
    const mailer = new Mailer({ host: "127.0.0.1", port: deadPort, disabled: false });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    mailer.send({ to: "a@example.com", subject: "s", text: "t", html: "<p>t</p>" });
    await vi.waitFor(() => expect(errorSpy).toHaveBeenCalled(), { timeout: 5000 });

    expect(String(errorSpy.mock.calls[0]![0])).toContain("mailer.send_failed");
  });

  it("JANKAIR_SMTP_DISABLE skips the network entirely", () => {
    const mailer = new Mailer({ host: "127.0.0.1", port: deadPort, disabled: true });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mailer.send({ to: "a@example.com", subject: "s", text: "t", html: "<p>t</p>" });
    expect(String(logSpy.mock.calls[0]![0])).toContain("mailer.disabled");
    logSpy.mockRestore();
  });
});
