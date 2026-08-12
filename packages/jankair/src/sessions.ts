import type { Flight } from "./universe.js";

/**
 * Ephemeral per-flow server state: browser sessions (T6's once-per-session
 * interstitial), the fare quotes the book page was shown (so V1's
 * repriced fare is what actually gets charged), and the held-back second
 * result batch behind T4's `restToken`. All of it is cleared by
 * `/api/admin/reset`.
 *
 * Sessions get a stable ORDINAL (1, 2, 3... in first-seen order since the
 * last reset). The client-generated `X-Jank-Session` id is random and
 * must never reach the event log — the ordinal is what gets logged, and
 * it is identical across two identically-scripted runs.
 */
export class SessionRegistry {
  private readonly ordinals = new Map<string, number>();
  private readonly verified = new Set<string>();
  private readonly quotes = new Map<string, number>();
  private readonly pendingBatches = new Map<string, Flight[]>();
  private restTokenCounter = 0;

  /** 1-based, first-seen order. Unknown/absent session ids collapse to 0. */
  ordinal(sessionId: string | undefined): number {
    if (!sessionId) return 0;
    const existing = this.ordinals.get(sessionId);
    if (existing !== undefined) return existing;
    const next = this.ordinals.size + 1;
    this.ordinals.set(sessionId, next);
    return next;
  }

  /** True the FIRST time a session asks; false forever after (T6). */
  claimVerification(sessionId: string): boolean {
    if (this.verified.has(sessionId)) return false;
    this.verified.add(sessionId);
    return true;
  }

  isVerified(sessionId: string): boolean {
    return this.verified.has(sessionId);
  }

  quoteKey(sessionId: string | undefined, flightId: string, date: string): string {
    return `${sessionId ?? "-"}|${flightId}|${date}`;
  }

  recordQuote(key: string, farePerPax: number): void {
    this.quotes.set(key, farePerPax);
  }

  quote(key: string): number | undefined {
    return this.quotes.get(key);
  }

  /** Parks batch 2 behind an opaque, deterministic token (`rest-1`, ...). */
  holdBatch(flights: Flight[]): string {
    this.restTokenCounter += 1;
    const token = `rest-${this.restTokenCounter}`;
    this.pendingBatches.set(token, flights);
    return token;
  }

  takeBatch(token: string): Flight[] | undefined {
    return this.pendingBatches.get(token);
  }

  clear(): void {
    this.ordinals.clear();
    this.verified.clear();
    this.quotes.clear();
    this.pendingBatches.clear();
    this.restTokenCounter = 0;
  }
}
