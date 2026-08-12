import type { Booking } from "../clients/jankair.js";
import type { ServiceEvent } from "../clients/mockSms.js";
import type { Assertion } from "../scenarioSchema.js";
import type { TranscriptEntry } from "../transcript.js";

/** Everything an evaluator is allowed to look at. Deliberately just the
 * two services' observable state — outcomes, not the agent's internals. */
export interface AssertionContext {
  bookings: Booking[];
  transcript: TranscriptEntry[];
  smsEvents: ServiceEvent[];
  jankairEvents: ServiceEvent[];
  /** Every number acting as "the user" in this scenario (one per
   * conversation thread). SMS assertions grade across all of them. */
  userNumbers: string[];
}

export interface AssertionResult {
  kind: Assertion["kind"];
  pass: boolean;
  /** Human-readable "what was expected vs what was seen". */
  detail: string;
  /** The assertion as authored, echoed for the evidence file. */
  spec: Assertion;
}

export type Evaluator<T extends Assertion = Assertion> = (
  assertion: T,
  ctx: AssertionContext,
) => { pass: boolean; detail: string };
