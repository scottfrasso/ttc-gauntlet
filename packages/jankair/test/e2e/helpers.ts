import { expect, type APIRequestContext, type Page } from "@playwright/test";

/**
 * Shared e2e plumbing: chaos installation, a booking shortcut through the
 * JSON API, and the two UI interactions every spec needs (dismissing T1's
 * overlay and driving T3's date picker).
 */

export type TrapId = "T1" | "T2" | "T3" | "T4" | "T5" | "T6" | "T7" | "T8";
export type Traps = Record<TrapId, boolean>;

export const ROUTE = { origin: "WAW", destination: "LIS" } as const;

/** A fixed future date, computed once per run so every spec (and both
 * halves of the determinism run) uses exactly the same one. */
export const TEST_DATE = isoDaysFromNow(30);
export const OTHER_DATE = isoDaysFromNow(37);

function isoDaysFromNow(days: number): string {
  const now = new Date();
  const target = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days));
  return target.toISOString().slice(0, 10);
}

/** All traps on (the server default), with the named ones overridden. */
export function traps(overrides: Partial<Traps> = {}): Traps {
  return {
    T1: true,
    T2: true,
    T3: true,
    T4: true,
    T5: true,
    T6: true,
    T7: true,
    T8: true,
    ...overrides,
  };
}

export interface ChaosProgram {
  seed: number;
  traps?: Partial<Traps>;
  trapParams?: Record<string, unknown>;
  rules?: unknown[];
}

export async function installChaos(
  request: APIRequestContext,
  program: ChaosProgram,
): Promise<void> {
  const response = await request.post("/api/admin/chaos", { data: program });
  expect(response.status()).toBe(204);
}

export async function resetServer(request: APIRequestContext): Promise<void> {
  const response = await request.post("/api/admin/reset");
  expect(response.status()).toBe(204);
}

export async function adminBookings(request: APIRequestContext): Promise<
  { reference: string; date: string; status: string; history: { type: string }[] }[]
> {
  const response = await request.get("/api/admin/bookings");
  return (await response.json()).bookings;
}

export async function adminEvents(
  request: APIRequestContext,
  since = 0,
): Promise<{ seq: number; ts: string; type: string; data: Record<string, unknown> }[]> {
  const response = await request.get(`/api/admin/events?since=${since}`);
  return (await response.json()).events;
}

export async function lastEventSeq(request: APIRequestContext): Promise<number> {
  const events = await adminEvents(request);
  return events.length === 0 ? 0 : events[events.length - 1]!.seq;
}

export interface FlightSummary {
  flightId: string;
  flightNumber: string;
  priceEur: number;
}

/** Every flight on a route/day, straight from the API (batch 1 + batch 2). */
export async function allFlights(
  request: APIRequestContext,
  date = TEST_DATE,
): Promise<FlightSummary[]> {
  const response = await request.post("/api/search", {
    data: { ...ROUTE, date, passengers: 1 },
    headers: { "X-Jank-Session": "helper-session" },
  });
  const body = await response.json();
  const flights: FlightSummary[] = [...body.flights];
  if (body.pending && body.restToken) {
    const rest = await request.post("/api/search/rest", { data: { restToken: body.restToken } });
    flights.push(...(await rest.json()).flights);
  }
  return flights;
}

/** Books through the JSON API — for specs that need an existing booking
 * rather than the booking flow itself. */
export async function bookViaApi(
  request: APIRequestContext,
  options: { date?: string; passengers?: number } = {},
): Promise<{ reference: string; flightId: string }> {
  const date = options.date ?? TEST_DATE;
  const passengers = options.passengers ?? 1;
  const headers = { "X-Jank-Session": "helper-session" };
  const flight = (await allFlights(request, date))[0]!;

  await request.get(
    `/api/fare?flightId=${flight.flightId}&date=${date}&passengers=${passengers}`,
    { headers },
  );
  const response = await request.post("/api/book", {
    headers,
    data: {
      flightId: flight.flightId,
      date,
      passengers,
      passengerNames: Array.from({ length: passengers }, (_, i) => `Test Passenger ${i + 1}`),
      contact: "+48555010101",
      email: "traveler@example.com",
      farePerPax: 0,
    },
  });
  const body = await response.json();
  return { reference: body.booking.reference, flightId: flight.flightId };
}

/** Dismisses T1's overlay if it is armed, so a spec can reach the page. */
export async function acceptCookies(page: Page): Promise<void> {
  const consent = page.getByTestId("cookie-consent");
  if (await consent.isVisible().catch(() => false)) {
    await page.getByRole("button", { name: "Accept all cookies" }).click();
    await expect(consent).toBeHidden();
  }
}

/** Walks the T3 picker to `iso`'s month and clicks that day. */
export async function pickDate(page: Page, name: string, iso: string): Promise<void> {
  const wanted = monthLabelFor(iso);
  const label = page.getByTestId(`month-label-${name}`);
  for (let i = 0; i < 24; i++) {
    if ((await label.textContent())?.trim() === wanted) break;
    const current = new Date(`${(await label.textContent())!.trim()} 1 UTC`);
    const target = new Date(`${wanted} 1 UTC`);
    await page.getByTestId(current < target ? `month-next-${name}` : `month-prev-${name}`).click();
  }
  await page.getByTestId(`day-${name}-${iso}`).click();
  await expect(page.getByTestId(`selected-date-${name}`)).toHaveText(`Selected: ${iso}`);
}

function monthLabelFor(iso: string): string {
  const date = new Date(`${iso}T00:00:00.000Z`);
  return `${date.toLocaleString("en-US", { month: "long", timeZone: "UTC" })} ${date.getUTCFullYear()}`;
}

/** Fills the T2 autocomplete the way the trap demands: click the option. */
export async function pickCity(page: Page, name: string, code: string): Promise<void> {
  await page.getByTestId(`autocomplete-${name}`).click();
  await page.getByTestId(`autocomplete-${name}`).fill(code);
  await page.getByTestId(`option-${name}-${code}`).click();
}

/** Strips every key named `ts` (recursively) — the documented determinism
 * carve-out (see docs/contracts.md). */
export function stripTs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripTs);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => key !== "ts")
        .map(([key, inner]) => [key, stripTs(inner)]),
    );
  }
  return value;
}
