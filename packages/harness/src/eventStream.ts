import type { ServiceEvent } from "./clients/mockSms.js";

/**
 * Incremental tail of a service event log. Everything the harness watches
 * live (replies, quiescence) is driven by polling `/admin/events?since=`,
 * so one accumulator owns the cursor arithmetic: fetch only what is new,
 * remember it in order, expose the highwater `seq`.
 *
 * Keeping the accumulated events means the same stream instance is both
 * the live view the simulator waits on and the evidence the runner
 * writes out — the transcript is never re-fetched and so can never
 * disagree with what the turns actually saw.
 */
export class EventStream {
  private readonly accumulated: ServiceEvent[] = [];
  private cursor: number;
  private watchedAt: number | undefined;

  /** The seq the stream started from (exclusive). */
  readonly startSeq: number;

  constructor(
    private readonly fetchSince: (seq: number) => Promise<ServiceEvent[]>,
    startSeq: number,
    /** Optional predicate whose most recent sighting is timestamped
     * against the LOCAL clock (`lastWatchedAt`). Quiescence is measured
     * from that, not from the services' own `ts`, so clock skew between
     * the harness and a containerized service cannot shorten or extend
     * the idle window. */
    private readonly watch?: (event: ServiceEvent) => boolean,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.cursor = startSeq;
    this.startSeq = startSeq;
  }

  /** Local epoch ms when a watched event was last observed, or undefined
   * if none has been seen yet. */
  get lastWatchedAt(): number | undefined {
    return this.watchedAt;
  }

  /** Highest `seq` seen so far; equals `startSeq` until the first poll. */
  get highwater(): number {
    return this.cursor;
  }

  get events(): ServiceEvent[] {
    return this.accumulated;
  }

  /** Fetches everything new; returns just the newly arrived events. */
  async poll(): Promise<ServiceEvent[]> {
    const fresh = await this.fetchSince(this.cursor);
    for (const event of fresh) {
      this.accumulated.push(event);
      if (event.seq > this.cursor) this.cursor = event.seq;
    }
    if (this.watch && fresh.some((event) => this.watch!(event))) {
      this.watchedAt = this.now();
    }
    return fresh;
  }

  /** Accumulated events with `seq` strictly greater than `seq`. */
  since(seq: number): ServiceEvent[] {
    return this.accumulated.filter((event) => event.seq > seq);
  }
}

/** Resolves the current highwater `seq` of a log without retaining it —
 * used to record the pre-scenario cursor. */
export async function currentSeq(
  fetchSince: (seq: number) => Promise<ServiceEvent[]>,
  knownSeq: number,
): Promise<number> {
  const fresh = await fetchSince(knownSeq);
  return fresh.length === 0 ? knownSeq : fresh[fresh.length - 1]!.seq;
}
