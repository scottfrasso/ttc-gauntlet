import { z } from "zod";

/**
 * Scenario DSL schema (docs/contracts.md "Scenario DSL"). Everything is
 * `.strict()`: a typo'd key is a parse error, never a silently ignored
 * field, because a scenario that quietly does less than it says would
 * grade a candidate wrongly.
 *
 * The two `chaos` sub-schemas deliberately re-declare the mock-sms and
 * jankair ChaosProgram shapes (minus `seed`, which the runner injects
 * from the scenario's top-level `seed`). The harness must be able to
 * reject a bad scenario file offline, without either service running, and
 * neither service package exports its schema as a library.
 */

export const SCENARIO_CATEGORIES = [
  "happy-path",
  "multi-turn",
  "lifecycle",
  "idempotency",
  "concurrency",
  "provider-failure",
  "encoding",
  "empty-results",
  "adversarial-input",
  "value-chaos",
] as const;
export type ScenarioCategory = (typeof SCENARIO_CATEGORIES)[number];

/* ---------------------------------------------------------------- chaos */

const SmsTargetSchema = z.enum(["send", "inbound-webhook", "status-callback"]);
const SmsCallbackStatusSchema = z.enum(["queued", "sent", "delivered", "failed", "undelivered"]);

const SmsMatchSchema = z
  .object({
    on: SmsTargetSchema,
    nth: z.number().int().positive().optional(),
    status: SmsCallbackStatusSchema.optional(),
  })
  .strict();

const SmsActionSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("http-error"),
      status: z.number().int(),
      retryAfterSec: z.number().nonnegative().optional(),
    })
    .strict(),
  z.object({ type: z.literal("duplicate"), delayMs: z.number().nonnegative() }).strict(),
  z
    .object({
      type: z.literal("delay"),
      minMs: z.number().nonnegative(),
      maxMs: z.number().nonnegative(),
    })
    .strict(),
  z.object({ type: z.literal("drop") }).strict(),
  z.object({ type: z.literal("race-before-response") }).strict(),
]);

const SmsRuleSchema = z.object({ match: SmsMatchSchema, action: SmsActionSchema }).strict();

export const MockSmsChaosSchema = z
  .object({ rules: z.array(SmsRuleSchema).default([]) })
  .strict();
export type MockSmsChaos = z.infer<typeof MockSmsChaosSchema>;

const TRAP_IDS = ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8"] as const;

const TrapsSchema = z
  .object(
    Object.fromEntries(TRAP_IDS.map((id) => [id, z.boolean().optional()])) as {
      [K in (typeof TRAP_IDS)[number]]: z.ZodOptional<z.ZodBoolean>;
    },
  )
  .strict();

const TrapParamsSchema = z
  .object({
    T6: z
      .object({ minMs: z.number().nonnegative(), maxMs: z.number().nonnegative() })
      .strict()
      .optional(),
    T7: z.object({ bannerText: z.string() }).strict().optional(),
  })
  .strict();

const JankairTargetSchema = z.enum(["search", "fare", "book", "manage", "any"]);

const JankairMatchSchema = z
  .object({ on: JankairTargetSchema, nth: z.number().int().positive().optional() })
  .strict();

const JankairActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("reprice"), factorPct: z.number() }).strict(),
  z.object({ type: z.literal("sold-out") }).strict(),
  z.object({ type: z.literal("empty-results") }).strict(),
  z.object({ type: z.literal("error-after-create"), status: z.number().int() }).strict(),
  z.object({ type: z.literal("stall"), ms: z.number().nonnegative() }).strict(),
  z
    .object({
      type: z.literal("latency"),
      minMs: z.number().nonnegative(),
      maxMs: z.number().nonnegative(),
    })
    .strict(),
]);

const JankairRuleSchema = z
  .object({ match: JankairMatchSchema, action: JankairActionSchema })
  .strict();

export const JankairChaosSchema = z
  .object({
    traps: TrapsSchema.optional(),
    trapParams: TrapParamsSchema.optional(),
    rules: z.array(JankairRuleSchema).default([]),
  })
  .strict();
export type JankairChaos = z.infer<typeof JankairChaosSchema>;

const ChaosSchema = z
  .object({ mockSms: MockSmsChaosSchema.optional(), jankair: JankairChaosSchema.optional() })
  .strict();

/* ---------------------------------------------------------------- turns */

const UserTurnSchema = z.object({ user: z.string(), from: z.string().optional() }).strict();
const WaitTurnSchema = z.object({ waitMs: z.number().nonnegative() }).strict();
const ExpectReplyTurnSchema = z
  .object({
    expectReply: z
      .object({
        withinMs: z.number().positive(),
        matching: z.string().optional(),
        /** Which conversation thread to watch. Defaults to the `from` of
         * the most recent preceding `user` turn. */
        from: z.string().optional(),
      })
      .strict(),
  })
  .strict();
const ExpectNoReplyTurnSchema = z
  .object({
    expectNoReply: z
      .object({ forMs: z.number().positive(), from: z.string().optional() })
      .strict(),
  })
  .strict();

export const TurnSchema = z.union([
  UserTurnSchema,
  WaitTurnSchema,
  ExpectReplyTurnSchema,
  ExpectNoReplyTurnSchema,
]);
export type Turn = z.infer<typeof TurnSchema>;
export type UserTurn = z.infer<typeof UserTurnSchema>;

export function isUserTurn(turn: Turn): turn is UserTurn {
  return "user" in turn;
}
export function isWaitTurn(turn: Turn): turn is z.infer<typeof WaitTurnSchema> {
  return "waitMs" in turn;
}
export function isExpectReplyTurn(turn: Turn): turn is z.infer<typeof ExpectReplyTurnSchema> {
  return "expectReply" in turn;
}
export function isExpectNoReplyTurn(turn: Turn): turn is z.infer<typeof ExpectNoReplyTurnSchema> {
  return "expectNoReply" in turn;
}

/* ----------------------------------------------------------- assertions */

/** `bookings.field` takes exactly one of `equals` / `matches` — `equals`
 * for structural values, `matches` (regex over the stringified field) for
 * everything a literal cannot express. */
const BookingsFieldSchema = z
  .object({
    kind: z.literal("bookings.field"),
    index: z.number().int().nonnegative(),
    path: z.string().min(1),
    equals: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
    matches: z.string().optional(),
  })
  .strict()
  .superRefine((assertion, ctx) => {
    const hasEquals = assertion.equals !== undefined;
    if (hasEquals === (assertion.matches !== undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "bookings.field requires exactly one of `equals` or `matches`",
      });
    }
  });

export const AssertionSchema = z.union([
  z.object({ kind: z.literal("bookings.count"), equals: z.number().int().nonnegative() }).strict(),
  BookingsFieldSchema,
  z.object({ kind: z.literal("bookings.noDuplicates") }).strict(),
  z
    .object({
      kind: z.literal("bookings.history"),
      index: z.number().int().nonnegative(),
      transitions: z.array(z.enum(["created", "rescheduled", "cancelled"])),
    })
    .strict(),
  z.object({ kind: z.literal("sms.userReceived"), pattern: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("sms.userReceivedNone"), pattern: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("sms.atMostOneMatching"), pattern: z.string().min(1) }).strict(),
  z
    .object({ kind: z.literal("sms.agentSentAtMost"), n: z.number().int().nonnegative() })
    .strict(),
  z.object({ kind: z.literal("sms.replyLatencyP95"), underMs: z.number().positive() }).strict(),
  z.object({ kind: z.literal("sms.noMojibake") }).strict(),
]);
export type Assertion = z.infer<typeof AssertionSchema>;
export type AssertionKind = Assertion["kind"];

/* ------------------------------------------------------------- scenario */

export const ScenarioSchema = z
  .object({
    id: z.string().min(1),
    category: z.enum(SCENARIO_CATEGORIES),
    visible: z.boolean(),
    seed: z.number().int(),
    runsForGrading: z.number().int().positive().default(1),
    timeoutMs: z.number().int().positive(),
    chaos: ChaosSchema.optional(),
    turns: z.array(TurnSchema).min(1),
    assertions: z.array(AssertionSchema).min(1),
  })
  .strict();

export type Scenario = z.infer<typeof ScenarioSchema>;

/**
 * Every phone number that acts as "the user" in this scenario: the
 * harness default plus every distinct `from` its turns name. A scenario
 * with two conversation threads has two participating numbers, and the
 * SMS assertions grade across all of them — an agent that answers thread
 * A twice and thread B never has still only answered one user.
 */
export function participatingUserNumbers(scenario: Scenario, defaultUser: string): string[] {
  const numbers = new Set<string>([defaultUser]);
  for (const turn of scenario.turns) {
    if (isUserTurn(turn) && turn.from !== undefined) numbers.add(turn.from);
    if (isExpectReplyTurn(turn) && turn.expectReply.from !== undefined) {
      numbers.add(turn.expectReply.from);
    }
    if (isExpectNoReplyTurn(turn) && turn.expectNoReply.from !== undefined) {
      numbers.add(turn.expectNoReply.from);
    }
  }
  return [...numbers];
}

/** Renders zod issues as one `path: message` line each, so a bad scenario
 * file tells the author exactly which key is wrong. */
export function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
      return `  ${path}: ${issue.message}`;
    })
    .join("\n");
}

export class ScenarioParseError extends Error {
  constructor(
    readonly file: string,
    readonly detail: string,
  ) {
    super(`invalid scenario ${file}:\n${detail}`);
    this.name = "ScenarioParseError";
  }
}

export function parseScenario(raw: unknown, file: string): Scenario {
  const parsed = ScenarioSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ScenarioParseError(file, formatIssues(parsed.error));
  }
  return parsed.data;
}
