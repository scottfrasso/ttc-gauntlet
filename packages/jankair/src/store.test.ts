import { describe, expect, it } from "vitest";
import { mulberry32 } from "@gauntlet/shared";
import { BookingStore } from "./store.js";

const input = {
  flightId: "WAW-LIS-JA123",
  flightNumber: "JA123",
  origin: "WAW",
  destination: "LIS",
  date: "2026-08-14",
  departureTimeLocal: "07:35",
  arrivalTimeLocal: "10:05",
  passengers: 2,
  passengerNames: ["Anna Kowalska", "Jan Kowalski"],
  contact: "+48555010101",
  email: "anna@example.com",
  farePerPax: 129,
};

describe("BookingStore.mintReference", () => {
  it("mints JNK-XXXXXX references from the seeded stream, avoiding O/0/I/1", () => {
    const store = new BookingStore();
    const rng = mulberry32(4206);
    for (let i = 0; i < 50; i++) {
      const reference = store.mintReference(rng);
      expect(reference).toMatch(/^JNK-[A-Z0-9]{6}$/);
      expect(reference.slice(4)).not.toMatch(/[OI01]/);
    }
  });

  it("is reproducible for the same seed", () => {
    const a = new BookingStore().mintReference(mulberry32(4206));
    const b = new BookingStore().mintReference(mulberry32(4206));
    expect(a).toBe(b);
  });

  it("redraws on collision instead of returning a duplicate", () => {
    const store = new BookingStore();
    const first = store.mintReference(mulberry32(4206));
    store.create(first, input);
    // Same seed, same first draw — the store must skip past it.
    expect(store.mintReference(mulberry32(4206))).not.toBe(first);
  });
});

describe("BookingStore lifecycle", () => {
  it("records a `created` history entry with the total charged", () => {
    const store = new BookingStore();
    const booking = store.create("JNK-AAAAAA", input);
    expect(booking.status).toBe("confirmed");
    expect(booking.email).toBe("anna@example.com");
    expect(booking.farePerPax).toBe(129);
    expect(booking.farePaid).toBe(258);
    expect(booking.history).toHaveLength(1);
    expect(booking.history[0]).toMatchObject({ type: "created", details: { farePaid: 258 } });
    expect(new Date(booking.history[0]!.ts).toISOString()).toBe(booking.history[0]!.ts);
  });

  it("records reschedules with fromDate, toDate and the fare delta", () => {
    const store = new BookingStore();
    store.create("JNK-AAAAAA", input);
    const updated = store.reschedule("JNK-AAAAAA", {
      flightId: "WAW-LIS-JA456",
      flightNumber: "JA456",
      date: "2026-08-20",
      departureTimeLocal: "18:00",
      arrivalTimeLocal: "20:30",
      farePerPax: 149,
    })!;

    expect(updated.date).toBe("2026-08-20");
    expect(updated.flightNumber).toBe("JA456");
    expect(updated.farePaid).toBe(298);
    expect(updated.history.map((h) => h.type)).toEqual(["created", "rescheduled"]);
    expect(updated.history[1]!.details).toEqual({
      fromDate: "2026-08-14",
      toDate: "2026-08-20",
      fareDelta: 40,
    });
  });

  it("records cancellation and refuses to act on a cancelled booking", () => {
    const store = new BookingStore();
    store.create("JNK-AAAAAA", input);
    const cancelled = store.cancel("JNK-AAAAAA")!;
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.history.map((h) => h.type)).toEqual(["created", "cancelled"]);

    expect(store.cancel("JNK-AAAAAA")).toBeUndefined();
    expect(
      store.reschedule("JNK-AAAAAA", {
        flightId: "WAW-LIS-JA456",
        flightNumber: "JA456",
        date: "2026-08-20",
        departureTimeLocal: "18:00",
        arrivalTimeLocal: "20:30",
        farePerPax: 149,
      }),
    ).toBeUndefined();
    expect(cancelled.history).toHaveLength(2);
  });

  it("returns undefined for unknown references and clears on reset", () => {
    const store = new BookingStore();
    store.create("JNK-AAAAAA", input);
    expect(store.get("JNK-ZZZZZZ")).toBeUndefined();
    expect(store.list()).toHaveLength(1);
    store.clear();
    expect(store.list()).toEqual([]);
  });
});
