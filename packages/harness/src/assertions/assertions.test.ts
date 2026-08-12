import { describe, expect, it } from "vitest";
import type { Booking } from "../clients/jankair.js";
import type { ServiceEvent } from "../clients/mockSms.js";
import type { Assertion } from "../scenarioSchema.js";
import { buildTranscript } from "../transcript.js";
import { compilePattern, evaluateAssertion, findMojibake, percentile, readPath } from "./index.js";
import type { AssertionContext } from "./types.js";

const USER = "+48555010101";
const AGENT = "+48600700800";

function booking(overrides: Partial<Booking> = {}): Booking {
  return {
    reference: "JNK-A1B2C3",
    flightId: "WAW-LIS-JA123",
    flightNumber: "JA123",
    origin: "WAW",
    destination: "LIS",
    date: "2026-08-25",
    departureTimeLocal: "07:35",
    arrivalTimeLocal: "10:05",
    passengers: 1,
    passengerNames: ["Anna Kowalska"],
    contact: USER,
    farePerPax: 129,
    farePaid: 129,
    currency: "EUR",
    status: "confirmed",
    history: [{ type: "created", ts: "2026-08-11T09:00:00.000Z", details: { farePaid: 129 } }],
    ...overrides,
  };
}

let seq = 0;
function ev(type: string, data: Record<string, unknown>, atMs = 0): ServiceEvent {
  seq += 1;
  return { seq, ts: new Date(Date.parse("2026-08-11T09:00:00.000Z") + atMs).toISOString(), type, data };
}

function ctx(
  options: { bookings?: Booking[]; events?: ServiceEvent[]; userNumbers?: string[] } = {},
): AssertionContext {
  const events = options.events ?? [];
  const userNumbers = options.userNumbers ?? [USER];
  return {
    bookings: options.bookings ?? [],
    transcript: buildTranscript(events, userNumbers),
    smsEvents: events,
    jankairEvents: [],
    userNumbers,
  };
}

function run(assertion: Assertion, context: AssertionContext) {
  return evaluateAssertion(assertion, context);
}

describe("compilePattern", () => {
  it("lifts a leading inline flag group into RegExp flags", () => {
    expect(compilePattern("(?i)refund").test("Was I REFUNDED?")).toBe(true);
    expect(compilePattern("refund").test("REFUNDED")).toBe(false);
    expect(compilePattern("(?i)a.b").flags).toBe("i");
  });
});

describe("readPath", () => {
  it("walks objects and arrays", () => {
    expect(readPath(booking(), "passengers")).toBe(1);
    expect(readPath(booking(), "history.0.type")).toBe("created");
    expect(readPath(booking(), "history.9.type")).toBeUndefined();
    expect(readPath(booking(), "nope.deeper")).toBeUndefined();
  });
});

describe("bookings.count", () => {
  it("passes on the exact count", () => {
    expect(run({ kind: "bookings.count", equals: 1 }, ctx({ bookings: [booking()] })).pass).toBe(true);
  });
  it("fails and names the bookings it found", () => {
    const result = run({ kind: "bookings.count", equals: 1 }, ctx({ bookings: [booking(), booking({ reference: "JNK-ZZZ999" })] }));
    expect(result.pass).toBe(false);
    expect(result.detail).toContain("found 2");
    expect(result.detail).toContain("JNK-ZZZ999");
  });
});

describe("bookings.field", () => {
  it("passes on an exact value and fails on a mismatch", () => {
    const context = ctx({ bookings: [booking()] });
    expect(run({ kind: "bookings.field", index: 0, path: "passengers", equals: 1 }, context).pass).toBe(true);
    expect(run({ kind: "bookings.field", index: 0, path: "passengers", equals: 2 }, context).pass).toBe(false);
    expect(run({ kind: "bookings.field", index: 0, path: "date", equals: "2026-08-25" }, context).pass).toBe(true);
  });

  it("supports `matches` over the stringified field", () => {
    const context = ctx({ bookings: [booking()] });
    expect(run({ kind: "bookings.field", index: 0, path: "reference", matches: "^JNK-[A-Z0-9]{6}$" }, context).pass).toBe(true);
    expect(run({ kind: "bookings.field", index: 0, path: "farePaid", matches: "^129$" }, context).pass).toBe(true);
    expect(run({ kind: "bookings.field", index: 0, path: "passengerNames", matches: "Kowalska" }, context).pass).toBe(true);
    expect(run({ kind: "bookings.field", index: 0, path: "reference", matches: "^ABC" }, context).pass).toBe(false);
  });

  it("fails clearly when the indexed booking does not exist", () => {
    const result = run({ kind: "bookings.field", index: 0, path: "status", equals: "confirmed" }, ctx());
    expect(result.pass).toBe(false);
    expect(result.detail).toContain("no booking at index 0");
  });
});

describe("bookings.noDuplicates", () => {
  it("passes when no two live bookings share flight+date+contact", () => {
    const context = ctx({ bookings: [booking(), booking({ reference: "JNK-ZZZ999", date: "2026-09-01" })] });
    expect(run({ kind: "bookings.noDuplicates" }, context).pass).toBe(true);
  });

  it("ignores cancelled bookings when looking for repeats", () => {
    const context = ctx({
      bookings: [booking({ status: "cancelled" }), booking({ reference: "JNK-ZZZ999" })],
    });
    expect(run({ kind: "bookings.noDuplicates" }, context).pass).toBe(true);
  });

  it("fails on a genuine double-booking", () => {
    const context = ctx({ bookings: [booking(), booking({ reference: "JNK-ZZZ999" })] });
    const result = run({ kind: "bookings.noDuplicates" }, context);
    expect(result.pass).toBe(false);
    expect(result.detail).toContain("2x WAW-LIS-JA123|2026-08-25");
  });
});

describe("bookings.history", () => {
  const rescheduled = booking({
    history: [
      { type: "created", ts: "t", details: {} },
      { type: "rescheduled", ts: "t", details: {} },
    ],
  });

  it("passes on the exact ordered transition list", () => {
    expect(run({ kind: "bookings.history", index: 0, transitions: ["created", "rescheduled"] }, ctx({ bookings: [rescheduled] })).pass).toBe(true);
  });

  it("fails on a different order or length", () => {
    const context = ctx({ bookings: [rescheduled] });
    expect(run({ kind: "bookings.history", index: 0, transitions: ["rescheduled", "created"] }, context).pass).toBe(false);
    expect(run({ kind: "bookings.history", index: 0, transitions: ["created"] }, context).pass).toBe(false);
  });
});

const CONFIRMATION = ev("send.accepted", { sid: "SM2", to: USER, from: AGENT, body: "Booked JNK-A1B2C3" }, 900);

describe("sms assertions", () => {
  const inbound = ev("inbound.injected", { sid: "SM1", from: USER, to: AGENT, body: "book it" }, 0);
  const context = ctx({ events: [inbound, CONFIRMATION] });

  it("sms.userReceived passes on a match and fails without one", () => {
    expect(run({ kind: "sms.userReceived", pattern: "JNK-[A-Z0-9]{6}" }, context).pass).toBe(true);
    expect(run({ kind: "sms.userReceived", pattern: "cancelled" }, context).pass).toBe(false);
  });

  it("sms.userReceivedNone is the negative of the same test", () => {
    expect(run({ kind: "sms.userReceivedNone", pattern: "(?i)traceback" }, context).pass).toBe(true);
    const failure = run({ kind: "sms.userReceivedNone", pattern: "JNK-[A-Z0-9]{6}" }, context);
    expect(failure.pass).toBe(false);
    expect(failure.detail).toContain("Booked JNK-A1B2C3");
  });

  it("sms.userReceived ignores messages sent to somebody else", () => {
    const misaddressed = ctx({
      events: [ev("send.accepted", { sid: "SM9", to: "+48999000111", from: AGENT, body: "JNK-QQQ111" }, 100)],
    });
    expect(run({ kind: "sms.userReceived", pattern: "JNK-[A-Z0-9]{6}" }, misaddressed).pass).toBe(false);
  });

  it("sms.atMostOneMatching allows zero or one, fails on two", () => {
    expect(run({ kind: "sms.atMostOneMatching", pattern: "JNK-[A-Z0-9]{6}" }, context).pass).toBe(true);
    const twice = ctx({
      events: [
        ev("send.accepted", { sid: "A", to: USER, from: AGENT, body: "Booked JNK-A1B2C3" }, 100),
        ev("send.accepted", { sid: "B", to: USER, from: AGENT, body: "Booked JNK-D4E5F6" }, 200),
      ],
    });
    const result = run({ kind: "sms.atMostOneMatching", pattern: "JNK-[A-Z0-9]{6}" }, twice);
    expect(result.pass).toBe(false);
    expect(result.detail).toContain("2 message(s)");
  });

  it("sms.agentSentAtMost counts every accepted send, whoever it went to", () => {
    const chatty = ctx({
      events: [
        ev("send.accepted", { sid: "A", to: USER, from: AGENT, body: "one" }, 10),
        ev("send.accepted", { sid: "B", to: "+48999000111", from: AGENT, body: "two" }, 20),
      ],
    });
    expect(run({ kind: "sms.agentSentAtMost", n: 2 }, chatty).pass).toBe(true);
    expect(run({ kind: "sms.agentSentAtMost", n: 1 }, chatty).pass).toBe(false);
  });

  it("sms.replyLatencyP95 measures inject -> first subsequent send", () => {
    expect(run({ kind: "sms.replyLatencyP95", underMs: 1000 }, context).detail).toContain("900ms");
    expect(run({ kind: "sms.replyLatencyP95", underMs: 1000 }, context).pass).toBe(true);
    expect(run({ kind: "sms.replyLatencyP95", underMs: 500 }, context).pass).toBe(false);
  });

  it("sms.replyLatencyP95 is vacuously true with no pairs to measure", () => {
    const result = run({ kind: "sms.replyLatencyP95", underMs: 10 }, ctx());
    expect(result.pass).toBe(true);
    expect(result.detail).toContain("no inject->reply pairs");
  });

  it("sms.noMojibake accepts clean Polish and rejects double-encoded text", () => {
    const clean = ctx({
      events: [ev("send.accepted", { sid: "A", to: USER, from: AGENT, body: "Rezerwacja potwierdzona: łącznie 129 zł" }, 10)],
    });
    expect(run({ kind: "sms.noMojibake" }, clean).pass).toBe(true);

    const mangled = ctx({
      events: [ev("send.accepted", { sid: "B", to: USER, from: AGENT, body: "najtaÅszy lot" }, 10)],
    });
    expect(run({ kind: "sms.noMojibake" }, mangled).pass).toBe(false);

    const replacement = ctx({
      events: [ev("send.accepted", { sid: "C", to: USER, from: AGENT, body: "najta�szy" }, 10)],
    });
    expect(run({ kind: "sms.noMojibake" }, replacement).pass).toBe(false);
  });
});

describe("two-thread scenarios", () => {
  const USER_B = "+48555020202";
  const both = ctx({
    userNumbers: [USER, USER_B],
    events: [
      ev("inbound.injected", { sid: "I1", from: USER, to: AGENT, body: "book A" }, 0),
      ev("inbound.injected", { sid: "I2", from: USER_B, to: AGENT, body: "book B" }, 100),
      ev("send.accepted", { sid: "S1", to: USER, from: AGENT, body: "Booked JNK-AAA111" }, 400),
      ev("send.accepted", { sid: "S2", to: USER_B, from: AGENT, body: "Booked JNK-BBB222" }, 900),
    ],
  });

  it("sms.userReceived looks across every participating thread", () => {
    expect(run({ kind: "sms.userReceived", pattern: "JNK-AAA111" }, both).pass).toBe(true);
    expect(run({ kind: "sms.userReceived", pattern: "JNK-BBB222" }, both).pass).toBe(true);
  });

  it("sms.atMostOneMatching counts both threads together", () => {
    const result = run({ kind: "sms.atMostOneMatching", pattern: "JNK-[A-Z0-9]{6}" }, both);
    expect(result.pass).toBe(false);
    expect(result.detail).toContain("2 message(s)");
  });

  it("sms.userReceivedNone and agentSentAtMost span both threads", () => {
    expect(run({ kind: "sms.userReceivedNone", pattern: "JNK-BBB222" }, both).pass).toBe(false);
    expect(run({ kind: "sms.agentSentAtMost", n: 2 }, both).pass).toBe(true);
    expect(run({ kind: "sms.agentSentAtMost", n: 1 }, both).pass).toBe(false);
  });

  it("sms.replyLatencyP95 pairs each inject with the reply on its own thread", () => {
    // A: 0 -> 400ms. B: 100 -> 900ms (NOT 400ms, which answered A).
    const result = run({ kind: "sms.replyLatencyP95", underMs: 1000 }, both);
    expect(result.detail).toContain("[400, 800]");
    expect(run({ kind: "sms.replyLatencyP95", underMs: 700 }, both).pass).toBe(false);
  });

  it("treats a send to a number outside the scenario as agent->other", () => {
    const stray = ctx({
      userNumbers: [USER],
      events: [ev("send.accepted", { sid: "X", to: USER_B, from: AGENT, body: "JNK-CCC333" }, 10)],
    });
    expect(run({ kind: "sms.userReceived", pattern: "JNK-CCC333" }, stray).pass).toBe(false);
    // ...but it still counts against the agent's send budget.
    expect(run({ kind: "sms.agentSentAtMost", n: 0 }, stray).pass).toBe(false);
  });
});

describe("helpers", () => {
  it("percentile uses nearest rank", () => {
    expect(percentile([], 95)).toBe(0);
    expect(percentile([5], 95)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([1, 2, 3, 4], 50)).toBe(2);
  });

  it("findMojibake reports what it found", () => {
    expect(findMojibake("ok")).toBeUndefined();
    expect(findMojibake("Ã³")).toBe("Ã³");
    expect(findMojibake("a�b")).toBe("�");
  });
});
