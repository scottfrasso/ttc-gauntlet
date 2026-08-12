import { getJson, postNoContent, waitForHealthz } from "./http.js";
import type { ServiceEvent } from "./mockSms.js";

/** docs/contracts.md "Booking shape" — the grader's ground truth. */
export interface BookingHistoryEntry {
  type: "created" | "rescheduled" | "cancelled";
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
  /** Total charged for ALL passengers. */
  farePaid: number;
  currency: string;
  status: "confirmed" | "cancelled";
  history: BookingHistoryEntry[];
}

export interface JankairChaosProgram {
  seed: number;
  traps?: Record<string, boolean>;
  trapParams?: Record<string, unknown>;
  rules: unknown[];
}

/**
 * Client for jankair's `/api/admin/*` API. Outcome assertions read
 * `bookings` from here — never from what the agent claimed over SMS —
 * which is the whole point of grading on outcomes.
 */
export class JankairClient {
  constructor(private readonly baseUrl: string) {}

  get url(): string {
    return this.baseUrl;
  }

  async waitUntilHealthy(timeoutMs = 30_000): Promise<void> {
    await waitForHealthz("jankair", `${this.baseUrl}/healthz`, timeoutMs);
  }

  async reset(): Promise<void> {
    await postNoContent("jankair", `${this.baseUrl}/api/admin/reset`);
  }

  async installChaos(program: JankairChaosProgram): Promise<void> {
    await postNoContent("jankair", `${this.baseUrl}/api/admin/chaos`, program);
  }

  async bookings(): Promise<Booking[]> {
    const body = await getJson<{ bookings: Booking[] }>(
      "jankair",
      `${this.baseUrl}/api/admin/bookings`,
    );
    return body.bookings;
  }

  async eventsSince(seq: number): Promise<ServiceEvent[]> {
    const body = await getJson<{ events: ServiceEvent[] }>(
      "jankair",
      `${this.baseUrl}/api/admin/events?since=${seq}`,
    );
    return body.events;
  }
}
