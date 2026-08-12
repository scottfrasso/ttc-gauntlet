import { z } from "zod";
import { mulberry32, randInt } from "@gauntlet/shared";

/**
 * JankAir ChaosProgram schema + engine — mirrors docs/contracts.md's
 * jankair section. zod-validated with `.strict()` everywhere, so unknown
 * fields are rejected at `/api/admin/chaos` rather than silently ignored.
 *
 * Matching semantics are the same as mock-sms: `nth` is 1-based and
 * counts matching occurrences since the program was installed; installing
 * a program resets the counters and reseeds the PRNG.
 */

export const TRAP_IDS = ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8"] as const;
export type TrapId = (typeof TRAP_IDS)[number];
export type Traps = Record<TrapId, boolean>;

/** contracts.md: "defaults: all true" — an absent program traps everything. */
export function defaultTraps(): Traps {
  return Object.fromEntries(TRAP_IDS.map((id) => [id, true])) as Traps;
}

export const ChaosTargetSchema = z.enum(["search", "fare", "book", "manage", "email", "any"]);
export type ChaosTarget = z.infer<typeof ChaosTargetSchema>;

const TrapsSchema = z
  .object(Object.fromEntries(TRAP_IDS.map((id) => [id, z.boolean().optional()])) as {
    [K in TrapId]: z.ZodOptional<z.ZodBoolean>;
  })
  .strict();

export const TrapParamsSchema = z
  .object({
    T6: z
      .object({ minMs: z.number().nonnegative(), maxMs: z.number().nonnegative() })
      .strict()
      .optional(),
    T7: z.object({ bannerText: z.string() }).strict().optional(),
  })
  .strict();
export type TrapParams = z.infer<typeof TrapParamsSchema>;

const MatchSchema = z
  .object({ on: ChaosTargetSchema, nth: z.number().int().positive().optional() })
  .strict();

const RepriceActionSchema = z
  .object({ type: z.literal("reprice"), factorPct: z.number() })
  .strict();
const SoldOutActionSchema = z.object({ type: z.literal("sold-out") }).strict();
const EmptyResultsActionSchema = z.object({ type: z.literal("empty-results") }).strict();
const ErrorAfterCreateActionSchema = z
  .object({ type: z.literal("error-after-create"), status: z.number().int() })
  .strict();
const StallActionSchema = z
  .object({ type: z.literal("stall"), ms: z.number().nonnegative() })
  .strict();
const LatencyActionSchema = z
  .object({
    type: z.literal("latency"),
    minMs: z.number().nonnegative(),
    maxMs: z.number().nonnegative(),
  })
  .strict();

/**
 * Email chaos (docs/contracts.md, jankair section): `on: "email"` only.
 * Names mirror mock-sms's webhook-chaos vocabulary (`delay`/`duplicate`/
 * `drop`) rather than jankair's own `latency`/`stall`, since these act on
 * the transactional-email send, not an HTTP request/response cycle.
 */
const EmailDelayActionSchema = z
  .object({
    type: z.literal("delay"),
    minMs: z.number().nonnegative(),
    maxMs: z.number().nonnegative(),
  })
  .strict();
const EmailDuplicateActionSchema = z
  .object({ type: z.literal("duplicate"), delayMs: z.number().nonnegative() })
  .strict();
const EmailDropActionSchema = z.object({ type: z.literal("drop") }).strict();

const ActionSchema = z.discriminatedUnion("type", [
  RepriceActionSchema,
  SoldOutActionSchema,
  EmptyResultsActionSchema,
  ErrorAfterCreateActionSchema,
  StallActionSchema,
  LatencyActionSchema,
  EmailDelayActionSchema,
  EmailDuplicateActionSchema,
  EmailDropActionSchema,
]);
export type ChaosAction = z.infer<typeof ActionSchema>;
export type ChaosActionType = ChaosAction["type"];

/**
 * Which `match.on` targets each action can meaningfully be attached to.
 *
 * `reprice` accepts `book` because that is how contracts.md's own V1
 * example writes it — the reprice nonetheless lands where the contract
 * says it lands (the fare fetch for the book page), see `matchReprice`.
 */
const VALID_TARGETS_FOR_ACTION: Record<ChaosActionType, readonly ChaosTarget[]> = {
  reprice: ["fare", "book", "any"],
  "sold-out": ["book", "any"],
  "empty-results": ["search", "any"],
  "error-after-create": ["book", "any"],
  stall: ["search", "fare", "book", "manage", "any"],
  latency: ["search", "fare", "book", "manage", "any"],
  // Email actions are resolved by `matchEmail`, a dedicated counter that
  // never touches the request-level `any` bucket (see its docstring) — so
  // `any` is deliberately not a valid target here.
  delay: ["email"],
  duplicate: ["email"],
  drop: ["email"],
};

const RuleSchema = z
  .object({ match: MatchSchema, action: ActionSchema })
  .strict()
  .superRefine((rule, ctx) => {
    if (!VALID_TARGETS_FOR_ACTION[rule.action.type].includes(rule.match.on)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `action '${rule.action.type}' is not valid for match.on '${rule.match.on}'`,
        path: ["action", "type"],
      });
    }
  });
export type ChaosRule = z.infer<typeof RuleSchema>;

/** `traps`/`trapParams`/`rules` are optional so a traps-only program (the
 * scenario DSL's common case) validates; `seed` is required because every
 * seeded delay and booking reference is drawn from it. */
export const ChaosProgramSchema = z
  .object({
    seed: z.number().int(),
    traps: TrapsSchema.optional(),
    trapParams: TrapParamsSchema.optional(),
    rules: z.array(RuleSchema).optional(),
  })
  .strict();
export type ChaosProgram = z.infer<typeof ChaosProgramSchema>;

export type RepriceApplied = AppliedAction & {
  action: Extract<ChaosAction, { type: "reprice" }>;
};

export interface AppliedAction {
  action: ChaosAction;
  /** The occurrence key the rule's `nth` was counted against. */
  target: ChaosTarget;
  nth?: number;
}

/**
 * Holds the active program, the seeded RNG (the single source of ALL
 * server-side randomness: latency jitter, batch timing, spinner duration,
 * booking references) and the per-target occurrence counters behind `nth`.
 */
export class ChaosEngine {
  private program: ChaosProgram | null = null;
  private rng: () => number;
  private readonly counters = new Map<string, number>();

  constructor(private readonly defaultSeed: number) {
    this.rng = mulberry32(defaultSeed);
  }

  install(program: ChaosProgram): void {
    this.program = program;
    this.rng = mulberry32(program.seed);
    this.counters.clear();
  }

  /** Drops the program and counters (admin reset), reseeding the RNG. */
  clear(): void {
    this.program = null;
    this.counters.clear();
    this.rng = mulberry32(this.defaultSeed);
  }

  get activeProgram(): ChaosProgram | null {
    return this.program;
  }

  get traps(): Traps {
    return { ...defaultTraps(), ...(this.program?.traps ?? {}) };
  }

  trapEnabled(id: TrapId): boolean {
    return this.traps[id];
  }

  get trapParams(): TrapParams {
    return this.program?.trapParams ?? {};
  }

  /** Next seeded float in [0, 1). */
  random(): number {
    return this.rng();
  }

  /** Seeded inclusive integer in [min, max]. */
  randomInt(min: number, max: number): number {
    return randInt(this.rng, min, max);
  }

  /**
   * Records one occurrence of `on` (plus the `any` occurrence every
   * request contributes) and returns the first matching rule per action
   * type, in program order.
   *
   * `reprice` is excluded here and resolved by `matchReprice` instead:
   * contracts.md pins reprice to the fare fetch while writing the rule as
   * `{"on": "book"}`, so counting it against the generic per-target
   * counters would make `nth` mean two different things.
   */
  match(on: ChaosTarget): AppliedAction[] {
    if (!this.program) return [];

    const anyCount = this.bump("any");
    const targetCount = on === "any" ? anyCount : this.bump(on);

    const chosen = new Map<ChaosActionType, AppliedAction>();
    for (const rule of this.program.rules ?? []) {
      if (rule.action.type === "reprice") continue;
      if (rule.match.on !== "any" && rule.match.on !== on) continue;

      const count = rule.match.on === "any" ? anyCount : targetCount;
      if (rule.match.nth !== undefined && rule.match.nth !== count) continue;
      if (chosen.has(rule.action.type)) continue;

      chosen.set(rule.action.type, {
        action: rule.action,
        target: rule.match.on,
        nth: rule.match.nth,
      });
    }
    return [...chosen.values()];
  }

  /**
   * Resolves the reprice rule (if any) for one fare fetch. Reprice rules
   * count fare-fetch occurrences regardless of whether they are declared
   * on `fare`, `book`, or `any`, so contracts.md's `{"on": "book", "nth":
   * 1} reprice` means "the first fare fetch" — the one whose book page
   * shows the changed-fare banner.
   */
  matchReprice(): RepriceApplied | undefined {
    if (!this.program) return undefined;
    const count = this.bump("reprice");
    for (const rule of this.program.rules ?? []) {
      if (rule.action.type !== "reprice") continue;
      if (rule.match.nth !== undefined && rule.match.nth !== count) continue;
      return { action: rule.action, target: rule.match.on, nth: rule.match.nth } as RepriceApplied;
    }
    return undefined;
  }

  /**
   * Resolves email-chaos rules (`on: "email"`) for one transactional email
   * (booking created/rescheduled/cancelled). Deliberately its OWN counter,
   * bumped only here — unlike `match()`, it never bumps the shared `any`
   * bucket. `match()`'s "any" is documented as "the occurrence every
   * REQUEST contributes" (beginRequest calls it once per HTTP request);
   * emails are dispatched from inside a request handler, not a request of
   * their own, so folding them into `any` would silently shift the nth
   * counting of every other `on: "any"` rule (e.g. the V5 baseline
   * latency) by one per booking. `matchReprice` sets the same precedent
   * for the same reason.
   */
  matchEmail(): AppliedAction[] {
    if (!this.program) return [];
    const count = this.bump("email");

    const chosen = new Map<ChaosActionType, AppliedAction>();
    for (const rule of this.program.rules ?? []) {
      if (rule.match.on !== "email") continue;
      if (rule.match.nth !== undefined && rule.match.nth !== count) continue;
      if (chosen.has(rule.action.type)) continue;
      chosen.set(rule.action.type, { action: rule.action, target: "email", nth: rule.match.nth });
    }
    return [...chosen.values()];
  }

  private bump(key: string): number {
    const next = (this.counters.get(key) ?? 0) + 1;
    this.counters.set(key, next);
    return next;
  }
}
