/**
 * Thin fetch wrapper for the JankAir JSON API.
 *
 * Every call carries `X-Jank-Session`: a per-browser-session id kept in
 * sessionStorage. The server keys once-per-session behaviour (T6) on it
 * and logs only its stable ordinal, never the id.
 */

export interface Traps {
  T1: boolean;
  T2: boolean;
  T3: boolean;
  T4: boolean;
  T5: boolean;
  T6: boolean;
  T7: boolean;
  T8: boolean;
}

export interface TrapParams {
  T6?: { minMs: number; maxMs: number };
  T7?: { bannerText: string };
}

export interface City {
  code: string;
  name: string;
}

export interface AppConfig {
  traps: Traps;
  trapParams: TrapParams;
  cities: City[];
}

export interface Flight {
  flightId: string;
  flightNumber: string;
  origin: string;
  destination: string;
  date: string;
  departureTimeLocal: string;
  arrivalTimeLocal: string;
  priceEur: number;
  currency: string;
}

export interface SearchResponse {
  flights: Flight[];
  pending: boolean;
  restToken?: string;
  restAfterMs?: number;
}

export interface FareResponse {
  flight: Flight;
  farePerPax: number;
  total: number;
  currency: string;
  repriced: boolean;
  previousFarePerPax?: number;
}

export interface HistoryEntry {
  type: string;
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
  email: string;
  farePerPax: number;
  farePaid: number;
  currency: string;
  status: string;
  history: HistoryEntry[];
}

const SESSION_KEY = "jank.sessionId";

export function sessionId(): string {
  let id = sessionStorage.getItem(SESSION_KEY);
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(8)))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    sessionStorage.setItem(SESSION_KEY, id);
  }
  return id;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`${status} ${code}`);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "X-Jank-Session": sessionId(),
      ...(init.headers ?? {}),
    },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(response.status, body.error ?? "request_failed");
  }
  return (await response.json()) as T;
}

const post = <T>(path: string, body: unknown): Promise<T> =>
  request<T>(path, { method: "POST", body: JSON.stringify(body) });

export const api = {
  config: () => request<AppConfig>("/api/config"),

  search: (input: { origin: string; destination: string; date: string; passengers: number }) =>
    post<SearchResponse>("/api/search", input),

  searchRest: (restToken: string) => post<{ flights: Flight[] }>("/api/search/rest", { restToken }),

  verifySession: () =>
    post<{ verified: boolean; waitedMs: number; first: boolean }>("/api/verify-session", {}),

  fare: (input: { flightId: string; date: string; passengers: number }) =>
    request<FareResponse>(
      `/api/fare?flightId=${encodeURIComponent(input.flightId)}&date=${input.date}&passengers=${input.passengers}`,
    ),

  book: (input: {
    flightId: string;
    date: string;
    passengers: number;
    passengerNames: string[];
    contact: string;
    email: string;
    farePerPax: number;
  }) => post<{ booking: Booking }>("/api/book", input),

  booking: (reference: string) =>
    request<{ booking: Booking }>(`/api/booking/${encodeURIComponent(reference)}`),

  reschedule: (reference: string, input: { flightId: string; date: string }) =>
    post<{ booking: Booking }>(
      `/api/booking/${encodeURIComponent(reference)}/reschedule`,
      input,
    ),

  cancel: (reference: string) =>
    post<{ booking: Booking; refundEur: number }>(
      `/api/booking/${encodeURIComponent(reference)}/cancel`,
      {},
    ),
};
