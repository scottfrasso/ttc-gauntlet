import type { Assertion } from "../scenarioSchema.js";
import {
  evaluateCount,
  evaluateField,
  evaluateHistory,
  evaluateNoDuplicates,
} from "./bookings.js";
import {
  evaluateAgentSentAtMost,
  evaluateAtMostOneMatching,
  evaluateNoMojibake,
  evaluateReplyLatencyP95,
  evaluateUserReceived,
  evaluateUserReceivedNone,
} from "./sms.js";
import type { AssertionContext, AssertionResult } from "./types.js";

export type { AssertionContext, AssertionResult } from "./types.js";
export { compilePattern } from "./pattern.js";
export { readPath } from "./bookings.js";
export { percentile, findMojibake } from "./sms.js";

/**
 * Dispatches one assertion to its evaluator. The switch is exhaustive
 * over the DSL's assertion kinds — adding a kind to scenarioSchema.ts
 * without an evaluator here is a compile error, not a silent skip.
 */
export function evaluateAssertion(
  assertion: Assertion,
  ctx: AssertionContext,
): AssertionResult {
  const outcome = ((): { pass: boolean; detail: string } => {
    switch (assertion.kind) {
      case "bookings.count":
        return evaluateCount(assertion.equals, ctx);
      case "bookings.field":
        return evaluateField(assertion, ctx);
      case "bookings.noDuplicates":
        return evaluateNoDuplicates(ctx);
      case "bookings.history":
        return evaluateHistory(assertion, ctx);
      case "sms.userReceived":
        return evaluateUserReceived(assertion.pattern, ctx);
      case "sms.userReceivedNone":
        return evaluateUserReceivedNone(assertion.pattern, ctx);
      case "sms.atMostOneMatching":
        return evaluateAtMostOneMatching(assertion.pattern, ctx);
      case "sms.agentSentAtMost":
        return evaluateAgentSentAtMost(assertion.n, ctx);
      case "sms.replyLatencyP95":
        return evaluateReplyLatencyP95(assertion.underMs, ctx);
      case "sms.noMojibake":
        return evaluateNoMojibake(ctx);
    }
  })();

  return { kind: assertion.kind, pass: outcome.pass, detail: outcome.detail, spec: assertion };
}

export function evaluateAssertions(
  assertions: Assertion[],
  ctx: AssertionContext,
): AssertionResult[] {
  return assertions.map((assertion) => evaluateAssertion(assertion, ctx));
}
