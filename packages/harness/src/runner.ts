import { sleep } from "./clients/http.js";
import { JankairClient, type Booking } from "./clients/jankair.js";
import { MailpitClient, type EmailEvidence } from "./clients/mailpit.js";
import { MockSmsClient, type ServiceEvent } from "./clients/mockSms.js";
import { evaluateAssertions } from "./assertions/index.js";
import type { HarnessConfig } from "./config.js";
import { currentSeq, EventStream } from "./eventStream.js";
import { evidenceDirFor, writeRunEvidence } from "./evidence.js";
import type { Logger } from "./logger.js";
import type { LoadedScenario } from "./loader.js";
import {
  relativeEvidencePath,
  scenarioState,
  type RunResult,
  type RunSetReport,
  type ScenarioResult,
} from "./report.js";
import {
  participatingUserNumbers,
  type Assertion,
  type Scenario,
  type Turn,
} from "./scenarioSchema.js";
import { runTurns, type TurnOutcome } from "./simulator.js";
import { TemplateResolver } from "./templates.js";
import { buildTranscript } from "./transcript.js";

/**
 * Scenario orchestration. One run is:
 *
 *   reset both services -> install chaos (scenario seed injected into
 *   both programs) -> record both event cursors -> execute turns -> wait
 *   for quiescence or the scenario timeout -> evaluate assertions ->
 *   write evidence.
 *
 * The reset happens per RUN, not per scenario, which is what makes
 * "run S01 twice, get identical results" true: no booking, chaos
 * counter, or pending timer survives into the next run. Event logs are
 * append-only and never truncated (docs/contracts.md), so isolation comes
 * from the cursor, not from erasing history.
 *
 * A failed turn (an `expectReply` that timed out) stops the REMAINING
 * TURNS — every later turn was written assuming that reply arrived — but
 * it does not stop the run: quiescence, evidence capture, and assertion
 * evaluation all still happen, because "the agent went silent AND booked
 * nothing" is a materially different failure from "the agent went silent
 * AND double-booked", and only the assertions can tell them apart.
 *
 * ## Infrastructure errors are not agent failures
 *
 * Everything that talks to an admin API — reset, chaos install, cursor
 * reads, the final bookings/events fetch — can fail for reasons that
 * have nothing to do with the agent. Those failures produce a run in the
 * `error` state with the cause recorded, NEVER a fabricated assertion
 * result: reporting "expected 1 booking, found 0" because
 * `/api/admin/bookings` was unreachable would blame a candidate for the
 * harness's own outage. An errored run does not stop the run set — the
 * remaining scenarios still run and the report is still written — but it
 * does make the exit code nonzero, because the run set did not prove
 * what it set out to prove.
 */

export interface RunnerOptions {
  config: HarnessConfig;
  logger: Logger;
  /** Run-set root; evidence and report.json/report.md land here. */
  reportRoot: string;
  /** Overrides each scenario's `runsForGrading` when set (`--runs`). */
  runsOverride?: number;
  /** Injected for tests; defaults to the real wall clock. */
  now?: () => Date;
}

function resolveTurn(turn: Turn, resolver: TemplateResolver): Turn {
  if ("user" in turn) return { ...turn, user: resolver.resolve(turn.user) };
  if ("expectReply" in turn) {
    const { withinMs, matching, from } = turn.expectReply;
    return {
      expectReply: {
        withinMs,
        ...(matching !== undefined ? { matching: resolver.resolve(matching) } : {}),
        ...(from !== undefined ? { from } : {}),
      },
    };
  }
  return turn;
}

function resolveAssertion(assertion: Assertion, resolver: TemplateResolver): Assertion {
  const next: Record<string, unknown> = { ...assertion };
  if (typeof next.equals === "string") next.equals = resolver.resolve(next.equals);
  if (typeof next.matches === "string") next.matches = resolver.resolve(next.matches);
  if (typeof next.pattern === "string") next.pattern = resolver.resolve(next.pattern);
  return next as Assertion;
}

/** Resolves `{{date:...}}` templates once per run, across turns and
 * assertions alike, so the SMS the user "typed" and the date the
 * assertion demands can never disagree. */
export function resolveScenario(scenario: Scenario, resolver: TemplateResolver): Scenario {
  return {
    ...scenario,
    turns: scenario.turns.map((turn) => resolveTurn(turn, resolver)),
    assertions: scenario.assertions.map((assertion) => resolveAssertion(assertion, resolver)),
  };
}

function isSendEvent(event: ServiceEvent): boolean {
  return event.type === "send.accepted" || event.type === "send.rejected";
}

/**
 * Blocks until mock-sms has gone `quiescenceMs` without accepting or
 * rejecting a send, or until the scenario deadline. Returns true when the
 * deadline won — the run timed out mid-conversation and its evidence
 * should be read as a snapshot, not a conclusion.
 *
 * The idle window is measured from the last send OBSERVED during the
 * turns, not from the moment quiescence started: a scenario whose agent
 * fell silent 8 seconds ago is 8 seconds into its window already, and
 * making it pay the full 10s again would just tax every run.
 */
async function waitForQuiescence(
  stream: EventStream,
  config: HarnessConfig,
  deadline: number,
  runStartedAt: number,
  logger: Logger,
): Promise<boolean> {
  let lastSendAt = stream.lastWatchedAt ?? runStartedAt;
  for (;;) {
    const fresh = await stream.poll();
    if (fresh.some(isSendEvent)) lastSendAt = Date.now();
    const idleFor = Date.now() - lastSendAt;
    if (idleFor >= config.quiescenceMs) {
      logger.debug("quiescence.reached", { idleForMs: idleFor });
      return false;
    }
    if (Date.now() >= deadline) {
      logger.warn("quiescence.timeout", { idleForMs: idleFor });
      return true;
    }
    await sleep(
      Math.min(
        config.pollIntervalMs,
        Math.max(1, deadline - Date.now()),
        Math.max(1, config.quiescenceMs - idleFor),
      ),
    );
  }
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function runOnce(
  loaded: LoadedScenario,
  run: number,
  options: RunnerOptions,
  clients: {
    sms: MockSmsClient;
    jankair: JankairClient;
    mailpit: MailpitClient;
    mailpitAvailable: boolean;
  },
  cursors: { sms: number; jankair: number },
): Promise<{ result: RunResult; cursors: { sms: number; jankair: number } }> {
  const { config, logger: parentLogger, reportRoot } = options;
  const now = options.now ?? (() => new Date());
  const logger = parentLogger.child({ scenario: loaded.scenario.id, run });
  const startedAt = now();
  const started = Date.now();

  const resolver = new TemplateResolver(startedAt);
  const scenario = resolveScenario(loaded.scenario, resolver);
  const userNumbers = participatingUserNumbers(scenario, config.userNumber);
  const evidenceDir = evidenceDirFor(reportRoot, scenario.id, run);

  logger.info("run.started", {
    seed: scenario.seed,
    timeoutMs: scenario.timeoutMs,
    userNumbers,
    templates: resolver.resolutions,
  });

  let infraError: string | undefined;
  let turnFailures: string[] = [];
  let turns: TurnOutcome[] = [];
  let timedOut = false;
  let smsStart = cursors.sms;
  let jankairStart = cursors.jankair;
  let stream: EventStream | undefined;

  try {
    // Reset -> install chaos -> record cursors. Cursors are taken AFTER
    // the chaos install so a run's evidence contains only that run's
    // activity. Any failure here is an infrastructure error: the run
    // never got to a state where the agent could be judged.
    await clients.sms.reset();
    await clients.jankair.reset();
    // Best-effort: Mailpit is optional infrastructure (docs/contracts.md).
    // A reset failure here — even for a Mailpit that answered the initial
    // probe but then went away — must never become this run's infra
    // error; the SMS-only flow stays fully gradeable regardless.
    if (clients.mailpitAvailable) {
      try {
        await clients.mailpit.reset();
      } catch (err) {
        logger.warn("mailpit.reset_failed", { error: describe(err) });
      }
    }
    await clients.sms.installChaos({
      seed: scenario.seed,
      rules: scenario.chaos?.mockSms?.rules ?? [],
    });
    await clients.jankair.installChaos({
      seed: scenario.seed,
      ...(scenario.chaos?.jankair?.traps ? { traps: scenario.chaos.jankair.traps } : {}),
      ...(scenario.chaos?.jankair?.trapParams
        ? { trapParams: scenario.chaos.jankair.trapParams }
        : {}),
      rules: scenario.chaos?.jankair?.rules ?? [],
    });

    smsStart = await currentSeq((seq) => clients.sms.eventsSince(seq), cursors.sms);
    jankairStart = await currentSeq((seq) => clients.jankair.eventsSince(seq), cursors.jankair);
    logger.debug("cursors.recorded", { smsSeq: smsStart, jankairSeq: jankairStart });

    stream = new EventStream((seq) => clients.sms.eventsSince(seq), smsStart, isSendEvent);

    const simulated = await runTurns({
      turns: scenario.turns,
      sms: clients.sms,
      stream,
      userNumber: config.userNumber,
      agentNumber: config.agentNumber,
      pollIntervalMs: config.pollIntervalMs,
      deadline: started + scenario.timeoutMs,
      logger,
    });
    turns = simulated.outcomes;
    turnFailures = simulated.failures;
    timedOut = await waitForQuiescence(
      stream,
      config,
      started + scenario.timeoutMs,
      started,
      logger,
    );
  } catch (err) {
    infraError = describe(err);
    logger.error("run.infra_error", { error: infraError });
  }

  // Collect ground truth. A failure here is an infrastructure error too —
  // an unreachable admin API must never be reported as "found 0 bookings".
  let smsEvents: ServiceEvent[] = stream?.events ?? [];
  let jankairEvents: ServiceEvent[] = [];
  let bookings: Booking[] = [];
  let groundTruthOk = infraError === undefined;

  if (infraError === undefined) {
    try {
      await stream!.poll();
      smsEvents = stream!.events;
      jankairEvents = await clients.jankair.eventsSince(jankairStart);
      bookings = await clients.jankair.bookings();
    } catch (err) {
      infraError = `failed to collect ground truth: ${describe(err)}`;
      groundTruthOk = false;
      logger.error("run.infra_error", { error: infraError });
    }
  }

  // Best-effort, same as the reset above: capturing Mailpit's inbox never
  // becomes this run's infra error, and its absence means no emails.json
  // rather than a thin/failed run.
  let emails: EmailEvidence[] | undefined;
  let emailsCapturedAt: string | undefined;
  if (clients.mailpitAvailable) {
    try {
      emails = await clients.mailpit.captureEvidence();
      emailsCapturedAt = now().toISOString();
    } catch (err) {
      logger.warn("mailpit.capture_failed", { error: describe(err) });
    }
  }

  const transcript = buildTranscript(smsEvents, userNumbers);
  const assertions = groundTruthOk
    ? evaluateAssertions(scenario.assertions, {
        bookings,
        transcript,
        smsEvents,
        jankairEvents,
        userNumbers,
      })
    : [];

  const state: RunResult["state"] =
    infraError !== undefined
      ? "error"
      : turnFailures.length === 0 && !timedOut && assertions.every((a) => a.pass)
        ? "pass"
        : "fail";

  await writeRunEvidence(evidenceDir, {
    scenarioId: scenario.id,
    run,
    userNumbers,
    transcript,
    smsEvents,
    jankairEvents,
    bookings,
    assertions,
    resolvedTemplates: resolver.resolutions,
    resolvedAt: resolver.resolvedAt,
    ...(infraError !== undefined ? { error: infraError } : {}),
    ...(emails !== undefined ? { emails, emailsCapturedAt } : {}),
  }).catch((err: unknown) => {
    logger.error("evidence.write_failed", { error: describe(err) });
  });

  logger.info("run.finished", {
    state,
    timedOut,
    turnFailures: turnFailures.length,
    assertionsFailed: assertions.filter((a) => !a.pass).length,
    durationMs: Date.now() - started,
  });

  return {
    result: {
      run,
      state,
      passed: state === "pass",
      timedOut,
      startedAt: startedAt.toISOString(),
      durationMs: Date.now() - started,
      userNumbers,
      turns,
      turnFailures,
      assertions,
      evidenceDir: relativeEvidencePath(reportRoot, evidenceDir),
      resolvedTemplates: resolver.resolutions,
      ...(infraError !== undefined ? { error: infraError } : {}),
    },
    cursors: {
      // Never rewind: a failed setup leaves the cursors where they were,
      // so the next run still starts after everything already logged.
      sms: Math.max(cursors.sms, smsStart, stream?.highwater ?? 0),
      jankair: Math.max(
        cursors.jankair,
        jankairStart,
        jankairEvents.length > 0 ? jankairEvents[jankairEvents.length - 1]!.seq : 0,
      ),
    },
  };
}

export async function runScenarios(
  scenarios: LoadedScenario[],
  target: string,
  options: RunnerOptions,
): Promise<RunSetReport> {
  const { config, logger } = options;
  const now = options.now ?? (() => new Date());
  const sms = new MockSmsClient(config.smsUrl);
  const jankair = new JankairClient(config.jankairUrl);
  const mailpit = new MailpitClient(config.mailpitUrl);

  // A service that never comes up is reported, not thrown: every run
  // then errors quickly and the report says exactly which service was
  // unreachable, which beats a bare stack trace and no report at all.
  for (const [name, wait] of [
    ["mock-sms", () => sms.waitUntilHealthy(config.healthTimeoutMs)],
    ["jankair", () => jankair.waitUntilHealthy(config.healthTimeoutMs)],
  ] as const) {
    try {
      await wait();
    } catch (err) {
      logger.error("service.unhealthy", { service: name, error: describe(err) });
    }
  }

  // Mailpit is optional (docs/contracts.md): a single quick, non-retrying
  // probe, not the wait-and-error treatment mock-sms/jankair get above.
  // Absent Mailpit is the common case and must never delay or error a run.
  const mailpitAvailable = await mailpit.probe();
  logger.info(mailpitAvailable ? "mailpit.available" : "mailpit.absent", {
    url: config.mailpitUrl,
  });

  const startedAt = now();
  const started = Date.now();
  logger.info("runset.started", {
    target,
    scenarios: scenarios.map((s) => s.scenario.id),
    reportDir: options.reportRoot,
  });

  // Cursors carry across scenarios: the logs are append-only, so each run
  // simply starts reading where the previous one stopped.
  let cursors = { sms: 0, jankair: 0 };
  const results: ScenarioResult[] = [];

  for (const loaded of scenarios) {
    const totalRuns = options.runsOverride ?? loaded.scenario.runsForGrading;
    const runs: RunResult[] = [];
    for (let run = 1; run <= totalRuns; run++) {
      const outcome = await runOnce(
        loaded,
        run,
        options,
        { sms, jankair, mailpit, mailpitAvailable },
        cursors,
      );
      cursors = outcome.cursors;
      runs.push(outcome.result);
    }
    // Multi-run scenarios pass if ANY run passes; every run is reported.
    const state = scenarioState(runs);
    results.push({
      id: loaded.scenario.id,
      category: loaded.scenario.category,
      visible: loaded.scenario.visible,
      seed: loaded.scenario.seed,
      file: loaded.file,
      state,
      passed: state === "pass",
      runs,
    });
    logger.info("scenario.finished", {
      scenario: loaded.scenario.id,
      state,
      runsPassed: runs.filter((r) => r.passed).length,
      runs: runs.length,
    });
  }

  const finishedAt = now();
  const report: RunSetReport = {
    target,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: Date.now() - started,
    smsUrl: config.smsUrl,
    jankairUrl: config.jankairUrl,
    passed: results.every((r) => r.state === "pass"),
    totals: {
      scenarios: results.length,
      passed: results.filter((r) => r.state === "pass").length,
      failed: results.filter((r) => r.state === "fail").length,
      errored: results.filter((r) => r.state === "error").length,
    },
    scenarios: results,
  };

  logger.info("runset.finished", { ...report.totals, passed: report.passed });
  return report;
}
