import { z } from "zod";
import { mulberry32 } from "@gauntlet/shared";

/**
 * ChaosProgram schema — mirrors docs/contracts.md's mock-sms section
 * exactly. zod-validated, unknown fields rejected (`.strict()`
 * everywhere). Cross-field rules ("match.status only applies to
 * status-callback", "action valid per target") are enforced via
 * `superRefine` so a malformed program is rejected at `/admin/chaos`
 * rather than silently no-op'ing later.
 */

export const ChaosTargetSchema = z.enum(["send", "inbound-webhook", "status-callback"]);
export type ChaosTarget = z.infer<typeof ChaosTargetSchema>;

export const StatusCallbackStatusSchema = z.enum([
  "queued",
  "sent",
  "delivered",
  "failed",
  "undelivered",
]);
export type StatusCallbackStatus = z.infer<typeof StatusCallbackStatusSchema>;

const MatchSchema = z
  .object({
    on: ChaosTargetSchema,
    nth: z.number().int().positive().optional(),
    status: StatusCallbackStatusSchema.optional(),
  })
  .strict();

const HttpErrorActionSchema = z
  .object({
    type: z.literal("http-error"),
    status: z.number().int(),
    retryAfterSec: z.number().nonnegative().optional(),
  })
  .strict();

const DuplicateActionSchema = z
  .object({ type: z.literal("duplicate"), delayMs: z.number().nonnegative() })
  .strict();

const DelayActionSchema = z
  .object({
    type: z.literal("delay"),
    minMs: z.number().nonnegative(),
    maxMs: z.number().nonnegative(),
  })
  .strict();

const DropActionSchema = z.object({ type: z.literal("drop") }).strict();

const RaceBeforeResponseActionSchema = z
  .object({ type: z.literal("race-before-response") })
  .strict();

const ActionSchema = z.discriminatedUnion("type", [
  HttpErrorActionSchema,
  DuplicateActionSchema,
  DelayActionSchema,
  DropActionSchema,
  RaceBeforeResponseActionSchema,
]);
export type ChaosAction = z.infer<typeof ActionSchema>;

/** Which `match.on` targets each action type is valid for (contracts.md). */
const VALID_TARGETS_FOR_ACTION: Record<ChaosAction["type"], readonly ChaosTarget[]> = {
  "http-error": ["send"],
  duplicate: ["inbound-webhook", "status-callback"],
  delay: ["inbound-webhook", "status-callback"],
  drop: ["inbound-webhook", "status-callback"],
  "race-before-response": ["status-callback"],
};

const RuleSchema = z
  .object({ match: MatchSchema, action: ActionSchema })
  .strict()
  .superRefine((rule, ctx) => {
    if (rule.match.status !== undefined && rule.match.on !== "status-callback") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "match.status is only valid when match.on is 'status-callback'",
        path: ["match", "status"],
      });
    }
    if (!VALID_TARGETS_FOR_ACTION[rule.action.type].includes(rule.match.on)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `action '${rule.action.type}' is not valid for match.on '${rule.match.on}'`,
        path: ["action", "type"],
      });
    }
  });
export type ChaosRule = z.infer<typeof RuleSchema>;

export const ChaosProgramSchema = z
  .object({ seed: z.number().int(), rules: z.array(RuleSchema) })
  .strict();
export type ChaosProgram = z.infer<typeof ChaosProgramSchema>;

/**
 * Holds the active ChaosProgram (if any) plus the seeded RNG and per-match
 * occurrence counters that back `nth`. Counters persist until a new
 * program is installed or `clear()` (admin reset) is called — per
 * docs/contracts.md decision on chaos matching.
 */
export class ChaosEngine {
  private program: ChaosProgram | null = null;
  private rng: () => number;
  private readonly counters = new Map<string, number>();

  constructor(defaultSeed: number) {
    this.rng = mulberry32(defaultSeed);
  }

  install(program: ChaosProgram): void {
    this.program = program;
    this.rng = mulberry32(program.seed);
    this.counters.clear();
  }

  /** Drops the active program and counters (admin reset); reseeds with `defaultSeed`. */
  clear(defaultSeed: number): void {
    this.program = null;
    this.counters.clear();
    this.rng = mulberry32(defaultSeed);
  }

  get activeProgram(): ChaosProgram | null {
    return this.program;
  }

  /** Next seeded float in [0, 1) — the sole source of chaos randomness. */
  random(): number {
    return this.rng();
  }

  /**
   * Records one occurrence of `on` (and of `on:status` when `status` is
   * given) and returns every action that applies: the first matching rule
   * (program order) for EACH distinct action type. Multiple actions of
   * different types can legitimately apply to the same occurrence (e.g.
   * contracts.md's example matches both `duplicate` and
   * `race-before-response` on the first "delivered" callback).
   */
  match(on: ChaosTarget, status?: StatusCallbackStatus): ChaosAction[] {
    if (!this.program) return [];

    const allCount = this.bump(on);
    const statusCount = status !== undefined ? this.bump(on, status) : undefined;

    const chosen = new Map<string, ChaosAction>();
    for (const rule of this.program.rules) {
      if (rule.match.on !== on) continue;
      if (rule.match.status !== undefined && rule.match.status !== status) continue;

      const relevantCount = rule.match.status !== undefined ? statusCount : allCount;
      if (rule.match.nth !== undefined && rule.match.nth !== relevantCount) continue;

      if (!chosen.has(rule.action.type)) {
        chosen.set(rule.action.type, rule.action);
      }
    }
    return [...chosen.values()];
  }

  private bump(on: ChaosTarget, status?: StatusCallbackStatus): number {
    const key = status !== undefined ? `${on}:${status}` : on;
    const next = (this.counters.get(key) ?? 0) + 1;
    this.counters.set(key, next);
    return next;
  }
}
