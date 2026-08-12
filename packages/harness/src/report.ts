import { mkdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import type { AssertionResult } from "./assertions/index.js";
import type { ScenarioCategory } from "./scenarioSchema.js";
import type { TurnOutcome } from "./simulator.js";

/**
 * Run-set results: the JSON a machine reads and the Markdown a human
 * grades from. `report.md` is written for someone who has never seen the
 * run — summary table first, then every assertion of every scenario with
 * a pointer to the evidence directory that proves it.
 *
 * Three states, not two. FAIL means the agent was measured and came up
 * short. ERROR means the harness never managed to measure it (a service
 * was unreachable, a chaos program was rejected, ground truth could not
 * be read) — a grader must not read that as a defect in the submission,
 * so it is rendered and totalled separately. Both are non-passing, and
 * either makes the exit code nonzero.
 */

export type RunState = "pass" | "fail" | "error";

export interface RunResult {
  run: number;
  state: RunState;
  /** Convenience mirror of `state === "pass"`. */
  passed: boolean;
  timedOut: boolean;
  startedAt: string;
  durationMs: number;
  /** Every number acting as "the user" in this run, one per thread. */
  userNumbers: string[];
  turns: TurnOutcome[];
  turnFailures: string[];
  assertions: AssertionResult[];
  /** Path to this run's evidence directory, relative to the run-set root. */
  evidenceDir: string;
  resolvedTemplates: Record<string, string>;
  /** Set when the run hit an infrastructure error (service down, chaos
   * rejected, ground truth unreadable) rather than a failed expectation.
   * When set, `state` is "error" and `assertions` is empty — the harness
   * refuses to invent assertion results it could not actually evaluate. */
  error?: string;
}

export interface ScenarioResult {
  id: string;
  category: ScenarioCategory;
  visible: boolean;
  seed: number;
  file: string;
  /** "pass" if ANY run passed; otherwise "error" if any run errored,
   * else "fail". */
  state: RunState;
  passed: boolean;
  runs: RunResult[];
}

export interface RunSetReport {
  target: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  smsUrl: string;
  jankairUrl: string;
  passed: boolean;
  totals: { scenarios: number; passed: number; failed: number; errored: number };
  scenarios: ScenarioResult[];
}

/** A scenario passes if any run passed. Failing to measure it at all
 * (error) is reported distinctly from measuring it and finding it
 * wanting (fail). */
export function scenarioState(runs: RunResult[]): RunState {
  if (runs.some((run) => run.state === "pass")) return "pass";
  if (runs.some((run) => run.state === "error")) return "error";
  return "fail";
}

export function summarizeRuns(runs: RunResult[]): { passed: number; failed: number } {
  return {
    passed: runs.filter((r) => r.passed).length,
    failed: runs.filter((r) => !r.passed).length,
  };
}

function runLabel(runs: RunResult[]): string {
  const { passed } = summarizeRuns(runs);
  return `${passed}/${runs.length}`;
}

function label(state: RunState): string {
  return state.toUpperCase();
}

export function renderReportMarkdown(report: RunSetReport): string {
  const lines: string[] = [];
  lines.push(`# Gauntlet run — ${report.target}`);
  lines.push("");
  lines.push(`- Started: \`${report.startedAt}\``);
  lines.push(`- Finished: \`${report.finishedAt}\` (${Math.round(report.durationMs / 1000)}s)`);
  lines.push(`- mock-sms: \`${report.smsUrl}\` · jankair: \`${report.jankairUrl}\``);
  lines.push(
    `- Result: **${report.passed ? "PASS" : "FAIL"}** — ${report.totals.passed}/${report.totals.scenarios} scenario(s) passed` +
      (report.totals.errored > 0
        ? `, ${report.totals.errored} could not be measured (**ERROR**)`
        : ""),
  );
  if (report.totals.errored > 0) {
    lines.push("");
    lines.push(
      "> **ERROR is not a submission defect.** Those scenarios never ran to a" +
        " measurable outcome — a service was unreachable, a chaos program was" +
        " rejected, or ground truth could not be read. Fix the environment and" +
        " re-run before grading them.",
    );
  }
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push("| Scenario | Category | Runs passed | Result |");
  lines.push("| --- | --- | --- | --- |");
  for (const scenario of report.scenarios) {
    lines.push(
      `| ${scenario.id} | ${scenario.category} | ${runLabel(scenario.runs)} | ${label(scenario.state)} |`,
    );
  }
  lines.push("");
  lines.push("## Detail");

  for (const scenario of report.scenarios) {
    lines.push("");
    lines.push(`### ${scenario.id} — ${label(scenario.state)}`);
    lines.push("");
    lines.push(
      `Category \`${scenario.category}\` · seed \`${scenario.seed}\` · source \`${scenario.file}\``,
    );
    if (scenario.runs.length > 1) {
      lines.push("");
      lines.push(
        `Multi-run scenario: passes if ANY run passes (${runLabel(scenario.runs)} runs passed).`,
      );
    }

    for (const run of scenario.runs) {
      lines.push("");
      lines.push(
        `#### run ${run.run} — ${label(run.state)} (${Math.round(run.durationMs / 1000)}s)`,
      );
      lines.push("");
      lines.push(`Evidence: \`${run.evidenceDir}/\``);
      if (run.userNumbers.length > 1) {
        lines.push("");
        lines.push(`Threads: ${run.userNumbers.map((n) => `\`${n}\``).join(", ")}`);
      }
      if (run.error) {
        lines.push("");
        lines.push(
          `> **Harness error — not graded:** ${run.error}` +
            (run.state === "error" && run.assertions.length === 0
              ? " Assertions were not evaluated."
              : ""),
        );
      }
      if (run.timedOut) {
        lines.push("");
        lines.push("> **Timed out** before reaching quiescence.");
      }
      if (run.turnFailures.length > 0) {
        lines.push("");
        lines.push("Turn failures:");
        for (const failure of run.turnFailures) lines.push(`- ${failure}`);
      }
      if (run.assertions.length === 0) {
        continue;
      }
      lines.push("");
      lines.push("| Assertion | Result | Detail |");
      lines.push("| --- | --- | --- |");
      for (const assertion of run.assertions) {
        lines.push(
          `| \`${assertion.kind}\` | ${assertion.pass ? "pass" : "**fail**"} | ${escapeCell(assertion.detail)} |`,
        );
      }
      const failed = run.assertions.filter((a) => !a.pass);
      if (failed.length > 0) {
        lines.push("");
        lines.push(
          `Failing assertions: ${failed.map((a) => `\`${a.kind}\``).join(", ")}. See \`${run.evidenceDir}/transcript.md\`, \`${run.evidenceDir}/bookings.json\`, \`${run.evidenceDir}/mock-sms-events.json\`.`,
        );
      }
    }
  }

  lines.push("");
  return lines.join("\n");
}

/** Table cells are one line: pipes and newlines would break the row. */
function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

export async function writeReport(rootDir: string, report: RunSetReport): Promise<void> {
  await mkdir(rootDir, { recursive: true });
  await writeFile(join(rootDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await writeFile(join(rootDir, "report.md"), renderReportMarkdown(report), "utf8");
}

/** Evidence paths are stored relative to the run-set root so a report
 * directory stays portable when it is copied or attached to a review. */
export function relativeEvidencePath(rootDir: string, evidenceDir: string): string {
  return relative(rootDir, evidenceDir) || ".";
}
