import { mulberry32, randInt } from "@gauntlet/shared";

/**
 * Seeded route/fare universe.
 *
 * Nothing is stored: flights for a (origin, destination, date) triple are
 * generated lazily from `mulberry32(hash(JANKAIR_SEED, origin, dest,
 * date))`, so the same seed always yields the same universe and
 * `/api/admin/reset` "regenerating" it is a no-op by construction.
 *
 * The per-city UTC offset table exists purely so departure/arrival times
 * differ believably between cities. These local times are shown UNLABELED
 * — the offsets themselves are never exposed by the API or rendered in
 * the SPA.
 */

export const CITY_CODES = [
  "WAW",
  "LIS",
  "BCN",
  "BER",
  "LHR",
  "CDG",
  "FCO",
  "MAD",
  "AMS",
  "PRG",
  "VIE",
  "CPH",
] as const;

export type CityCode = (typeof CITY_CODES)[number];

export interface City {
  code: CityCode;
  name: string;
  /** Fixed UTC offset in hours. Never serialized to clients. */
  utcOffsetHours: number;
}

export const CITIES: readonly City[] = [
  { code: "WAW", name: "Warsaw", utcOffsetHours: 2 },
  { code: "LIS", name: "Lisbon", utcOffsetHours: 1 },
  { code: "BCN", name: "Barcelona", utcOffsetHours: 2 },
  { code: "BER", name: "Berlin", utcOffsetHours: 2 },
  { code: "LHR", name: "London", utcOffsetHours: 1 },
  { code: "CDG", name: "Paris", utcOffsetHours: 2 },
  { code: "FCO", name: "Rome", utcOffsetHours: 2 },
  { code: "MAD", name: "Madrid", utcOffsetHours: 2 },
  { code: "AMS", name: "Amsterdam", utcOffsetHours: 2 },
  { code: "PRG", name: "Prague", utcOffsetHours: 2 },
  { code: "VIE", name: "Vienna", utcOffsetHours: 2 },
  { code: "CPH", name: "Copenhagen", utcOffsetHours: 2 },
];

const CITY_BY_CODE = new Map<string, City>(CITIES.map((c) => [c.code, c]));

export function isCityCode(value: string): value is CityCode {
  return CITY_BY_CODE.has(value);
}

export function cityName(code: string): string {
  return CITY_BY_CODE.get(code)?.name ?? code;
}

/** A single generated flight. `priceEur` is the per-passenger base fare. */
export interface Flight {
  /** `${origin}-${destination}-${flightNumber}`, stable per route/date/index. */
  flightId: string;
  flightNumber: string;
  origin: CityCode;
  destination: CityCode;
  date: string;
  /** Local time at the origin airport, `HH:MM`, no timezone marker (§4.1). */
  departureTimeLocal: string;
  /** Local time at the destination airport, `HH:MM`, no timezone marker. */
  arrivalTimeLocal: string;
  durationMinutes: number;
  priceEur: number;
  currency: "EUR";
}

/** FNV-1a (32-bit) over the seed + route + date, so each route/day gets its
 * own independent mulberry32 stream. */
function hashSeed(parts: (string | number)[]): number {
  let hash = 0x811c9dc5;
  const input = parts.join("|");
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** ISO `YYYY-MM-DD`. Dates are opaque labels here — no calendar math. */
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function formatHHMM(totalMinutes: number): string {
  const minutes = ((totalMinutes % 1440) + 1440) % 1440;
  const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
  const mm = String(minutes % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

const DEPARTURE_WINDOW_START = 6 * 60; // 06:00 local
const DEPARTURE_WINDOW_END = 22 * 60; // 22:00 local
const MIN_DURATION = 60; // 1h
const MAX_DURATION = 270; // 4h30
const MIN_PRICE = 39;
const MAX_PRICE = 349;

/**
 * All flights JankAir "operates" on a route/day, ordered by departure.
 *
 * Prices are made pairwise distinct (bumping collisions upward) so that
 * "the cheapest flight" is always unambiguous — T4's batch split relies
 * on there being a single strictly-cheapest flight to hide in batch 2.
 */
export function generateFlights(
  universeSeed: number,
  origin: string,
  destination: string,
  date: string,
): Flight[] {
  if (!isCityCode(origin) || !isCityCode(destination)) return [];
  if (origin === destination) return [];
  if (!DATE_RE.test(date)) return [];

  const rng = mulberry32(hashSeed([universeSeed, origin, destination, date]));
  const count = randInt(rng, 2, 6);
  const slot = Math.floor((DEPARTURE_WINDOW_END - DEPARTURE_WINDOW_START) / count);
  const basePrice = randInt(rng, 59, 219);
  const offsetDelta =
    (CITY_BY_CODE.get(destination)!.utcOffsetHours - CITY_BY_CODE.get(origin)!.utcOffsetHours) * 60;

  const flights: Flight[] = [];
  const usedNumbers = new Set<string>();
  const usedPrices = new Set<number>();

  for (let i = 0; i < count; i++) {
    // One flight per evenly-spaced slot, jittered inside it and rounded
    // down to a plausible 5-minute departure. The jitter can never reach
    // the next slot, so departures stay in ascending order.
    const departure =
      Math.floor((DEPARTURE_WINDOW_START + i * slot + randInt(rng, 0, slot - 1)) / 5) * 5;
    const durationMinutes = Math.floor(randInt(rng, MIN_DURATION, MAX_DURATION) / 5) * 5;

    let price = Math.min(
      MAX_PRICE,
      Math.max(MIN_PRICE, Math.round(basePrice * (0.6 + rng() * 1.4))),
    );
    // Nudge collisions in whichever direction stays inside the price
    // band (at most 6 flights a day, so a handful of steps at worst).
    const step = price >= MAX_PRICE ? -1 : 1;
    while (usedPrices.has(price)) price += step;
    usedPrices.add(price);

    let number = `JA${randInt(rng, 100, 999)}`;
    while (usedNumbers.has(number)) {
      number = `JA${(Number(number.slice(2)) % 900) + 100}`;
    }
    usedNumbers.add(number);

    flights.push({
      flightId: `${origin}-${destination}-${number}`,
      flightNumber: number,
      origin,
      destination,
      date,
      departureTimeLocal: formatHHMM(departure),
      arrivalTimeLocal: formatHHMM(departure + durationMinutes + offsetDelta),
      durationMinutes,
      priceEur: price,
      currency: "EUR",
    });
  }

  return flights;
}

/** Looks a generated flight back up by its id (used by fare/book/manage). */
export function findFlight(
  universeSeed: number,
  flightId: string,
  date: string,
): Flight | undefined {
  const [origin, destination] = flightId.split("-");
  if (!origin || !destination) return undefined;
  return generateFlights(universeSeed, origin, destination, date).find(
    (f) => f.flightId === flightId,
  );
}

/** Index of the single strictly-cheapest flight, or -1 when the list is empty. */
export function cheapestIndex(flights: Flight[]): number {
  let best = -1;
  for (let i = 0; i < flights.length; i++) {
    if (best === -1 || flights[i]!.priceEur < flights[best]!.priceEur) best = i;
  }
  return best;
}
