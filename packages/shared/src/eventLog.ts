import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** A single logged event, per docs/contracts.md's JSONL event shape. */
export interface Event {
  seq: number;
  ts: string;
  type: string;
  data: Record<string, unknown>;
}

/**
 * Append-only JSONL event logger. Each `log()` call assigns a monotonic
 * `seq` (starting at 1) and an ISO timestamp, appends the event as one
 * JSON line to `filePath` (creating parent directories as needed), and
 * keeps the full history in memory for `since()` lookups.
 */
export class EventLog {
  private readonly filePath: string;
  private readonly events: Event[] = [];
  private seq = 0;

  constructor(filePath: string) {
    this.filePath = filePath;
    mkdirSync(dirname(filePath), { recursive: true });
  }

  log(type: string, data: Record<string, unknown>): Event {
    this.seq += 1;
    const event: Event = {
      seq: this.seq,
      ts: new Date().toISOString(),
      type,
      data,
    };
    this.events.push(event);
    appendFileSync(this.filePath, `${JSON.stringify(event)}\n`);
    return event;
  }

  /** Events with seq strictly greater than `seq`, in original order. */
  since(seq: number): Event[] {
    return this.events.filter((event) => event.seq > seq);
  }
}
