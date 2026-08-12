import { describe, expect, it } from "vitest";
import { CITY_CODES, cheapestIndex, findFlight, generateFlights } from "./universe.js";

describe("generateFlights", () => {
  it("is deterministic for the same seed, route and date", () => {
    const a = generateFlights(1337, "WAW", "LIS", "2026-08-14");
    const b = generateFlights(1337, "WAW", "LIS", "2026-08-14");
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(0);
  });

  it("produces a different day's flights for a different date", () => {
    const a = generateFlights(1337, "WAW", "LIS", "2026-08-14");
    const b = generateFlights(1337, "WAW", "LIS", "2026-08-15");
    expect(a).not.toEqual(b);
  });

  it("produces a different universe for a different seed", () => {
    const a = generateFlights(1337, "WAW", "LIS", "2026-08-14");
    const b = generateFlights(4206, "WAW", "LIS", "2026-08-14");
    expect(a).not.toEqual(b);
  });

  it("returns nothing for unknown codes, same-city routes, or bad dates", () => {
    expect(generateFlights(1337, "XXX", "LIS", "2026-08-14")).toEqual([]);
    expect(generateFlights(1337, "WAW", "WAW", "2026-08-14")).toEqual([]);
    expect(generateFlights(1337, "WAW", "LIS", "14/08/2026")).toEqual([]);
  });

  it("keeps every generated flight inside the spec's bounds", () => {
    const date = "2026-08-14";
    for (const origin of CITY_CODES) {
      for (const destination of CITY_CODES) {
        if (origin === destination) continue;
        const flights = generateFlights(1337, origin, destination, date);
        expect(flights.length).toBeGreaterThanOrEqual(2);
        expect(flights.length).toBeLessThanOrEqual(6);

        const departures = flights.map((f) => f.departureTimeLocal);
        expect([...departures].sort()).toEqual(departures);

        for (const flight of flights) {
          expect(flight.departureTimeLocal >= "06:00").toBe(true);
          expect(flight.departureTimeLocal <= "22:00").toBe(true);
          expect(flight.durationMinutes).toBeGreaterThanOrEqual(60);
          expect(flight.durationMinutes).toBeLessThanOrEqual(270);
          expect(flight.priceEur).toBeGreaterThanOrEqual(39);
          expect(flight.priceEur).toBeLessThanOrEqual(349);
          expect(flight.flightNumber).toMatch(/^JA\d{3}$/);
          expect(flight.flightId).toBe(`${origin}-${destination}-${flight.flightNumber}`);
        }

        // Flight numbers and prices are unique within a route/day, so
        // "the cheapest flight" is never ambiguous (T4 depends on it).
        expect(new Set(flights.map((f) => f.flightNumber)).size).toBe(flights.length);
        expect(new Set(flights.map((f) => f.priceEur)).size).toBe(flights.length);
      }
    }
  });

  it("never leaks a UTC offset, but arrival times still reflect one", () => {
    const [outbound] = generateFlights(1337, "WAW", "LIS", "2026-08-14");
    expect(outbound).toBeDefined();
    expect(Object.keys(outbound!)).not.toContain("utcOffsetHours");
    // WAW (+2) -> LIS (+1): arrival local clock advances by duration - 60min.
    const depMinutes = toMinutes(outbound!.departureTimeLocal);
    const arrMinutes = toMinutes(outbound!.arrivalTimeLocal);
    expect((arrMinutes - depMinutes + 1440) % 1440).toBe(outbound!.durationMinutes - 60);
  });
});

describe("findFlight", () => {
  it("round-trips a generated flight by id", () => {
    const flights = generateFlights(1337, "BER", "MAD", "2026-09-01");
    const target = flights[1]!;
    expect(findFlight(1337, target.flightId, "2026-09-01")).toEqual(target);
  });

  it("returns undefined for an id that is not in that day's universe", () => {
    expect(findFlight(1337, "BER-MAD-JA999", "2026-09-01")).toBeUndefined();
    expect(findFlight(1337, "nonsense", "2026-09-01")).toBeUndefined();
  });
});

describe("cheapestIndex", () => {
  it("finds the single cheapest flight", () => {
    const flights = generateFlights(1337, "WAW", "LIS", "2026-08-14");
    const index = cheapestIndex(flights);
    const prices = flights.map((f) => f.priceEur);
    expect(prices[index]).toBe(Math.min(...prices));
  });

  it("returns -1 for an empty list", () => {
    expect(cheapestIndex([])).toBe(-1);
  });
});

function toMinutes(hhmm: string): number {
  const [hours, minutes] = hhmm.split(":").map(Number);
  return hours! * 60 + minutes!;
}
