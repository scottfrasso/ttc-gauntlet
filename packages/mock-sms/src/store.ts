import { randomBytes } from "node:crypto";

/**
 * In-memory Message resource store — the subset of Twilio's Message
 * resource this provider implements. Internal bookkeeping (StatusCallback
 * URL, timer handles) is kept alongside each record but deliberately
 * excluded from `toMessageResource()`'s public JSON shape.
 */

export type MessageStatus =
  | "queued"
  | "sent"
  | "delivered"
  | "failed"
  | "undelivered"
  | "received";

export type MessageDirection = "outbound-api" | "inbound";

export interface MessageRecord {
  sid: string;
  accountSid: string;
  from: string;
  to: string;
  body: string;
  status: MessageStatus;
  numSegments: number;
  numMedia: number;
  direction: MessageDirection;
  dateCreated: Date;
  dateUpdated: Date;
  dateSent: Date | null;
  /** Not part of the public Twilio-shaped resource; used to fire callbacks. */
  statusCallbackUrl?: string;
}

export interface MessageResourceJSON {
  sid: string;
  account_sid: string;
  from: string;
  to: string;
  body: string;
  status: MessageStatus;
  num_segments: string;
  num_media: string;
  direction: MessageDirection;
  date_created: string;
  date_updated: string;
  date_sent: string | null;
  api_version: "2010-04-01";
  price: null;
  error_code: null;
  error_message: null;
  uri: string;
}

/** Twilio formats dates as RFC 2822 with a "+0000" offset, e.g.
 * "Mon, 11 Aug 2026 09:00:00 +0000". `Date.toUTCString()` produces the
 * identical layout with a "GMT" suffix, so a straight replace suffices. */
export function toRfc2822(date: Date): string {
  return date.toUTCString().replace("GMT", "+0000");
}

export function newMessageSid(): string {
  return `SM${randomBytes(16).toString("hex")}`;
}

export function toMessageResource(record: MessageRecord): MessageResourceJSON {
  return {
    sid: record.sid,
    account_sid: record.accountSid,
    from: record.from,
    to: record.to,
    body: record.body,
    status: record.status,
    num_segments: String(record.numSegments),
    num_media: String(record.numMedia),
    direction: record.direction,
    date_created: toRfc2822(record.dateCreated),
    date_updated: toRfc2822(record.dateUpdated),
    date_sent: record.dateSent ? toRfc2822(record.dateSent) : null,
    api_version: "2010-04-01",
    price: null,
    error_code: null,
    error_message: null,
    uri: `/2010-04-01/Accounts/${record.accountSid}/Messages/${record.sid}.json`,
  };
}

export interface CreateMessageInput {
  accountSid: string;
  from: string;
  to: string;
  body: string;
  numSegments: number;
  direction: MessageDirection;
  status: MessageStatus;
  statusCallbackUrl?: string;
}

export interface ListFilter {
  to?: string;
  from?: string;
  page?: number;
  pageSize?: number;
}

export interface ListResult {
  messages: MessageRecord[];
  page: number;
  pageSize: number;
}

export class MessageStore {
  private readonly messages = new Map<string, MessageRecord>();

  create(input: CreateMessageInput): MessageRecord {
    const now = new Date();
    const record: MessageRecord = {
      sid: newMessageSid(),
      accountSid: input.accountSid,
      from: input.from,
      to: input.to,
      body: input.body,
      status: input.status,
      numSegments: input.numSegments,
      numMedia: 0,
      direction: input.direction,
      dateCreated: now,
      dateUpdated: now,
      dateSent: input.status === "sent" || input.status === "delivered" ? now : null,
      statusCallbackUrl: input.statusCallbackUrl,
    };
    this.messages.set(record.sid, record);
    return record;
  }

  get(sid: string): MessageRecord | undefined {
    return this.messages.get(sid);
  }

  /** Applies a status transition, bumping `dateUpdated` (and `dateSent` on first send). */
  setStatus(sid: string, status: MessageStatus): MessageRecord | undefined {
    const record = this.messages.get(sid);
    if (!record) return undefined;
    record.status = status;
    record.dateUpdated = new Date();
    if (record.dateSent === null && (status === "sent" || status === "delivered")) {
      record.dateSent = record.dateUpdated;
    }
    return record;
  }

  list(filter: ListFilter = {}): ListResult {
    const pageSize = filter.pageSize ?? 50;
    const page = filter.page ?? 0;

    // Twilio lists most-recent-first.
    let matches = [...this.messages.values()].sort(
      (a, b) => b.dateCreated.getTime() - a.dateCreated.getTime(),
    );
    if (filter.to) matches = matches.filter((m) => m.to === filter.to);
    if (filter.from) matches = matches.filter((m) => m.from === filter.from);

    const start = page * pageSize;
    return { messages: matches.slice(start, start + pageSize), page, pageSize };
  }

  clear(): void {
    this.messages.clear();
  }
}
