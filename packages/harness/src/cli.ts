#!/usr/bin/env node
import { join } from "node:path";
import { parseArgs, type ListArgs, type RunArgs } from "./args.js";
import { loadConfig } from "./config.js";
import { loadFromDirs, resolveTarget } from "./loader.js";
import { createLogger } from "./logger.js";
import { writeReport } from "./report.js";
import { runScenarios } from "./runner.js";

/**
 * `gauntlet` entry point. Everything a run emits on stdout is JSONL — the
 * harness models the observability standard candidates are held to;
 * `gauntlet list` is the one exception, because a scenario table is a
 * terminal query, not a run.
 *
 * Exit code is 0 iff every scenario passed — this is what CI and the ship
 * checks key off.
 */

const USAGE = `Usage:
  gauntlet run <scenario-id|visible|hidden|path> [--dir <dir>]... [--runs N] [--report-dir <dir>]
  gauntlet list [--dir <dir>]...
  gauntlet --help

Environment:
  HARNESS_SMS_URL           mock-sms base URL   (default http://localhost:7001)
  HARNESS_JANKAIR_URL       jankair base URL    (default http://localhost:7002)
  HARNESS_MAILPIT_URL       Mailpit base URL    (default http://localhost:8025)
  HARNESS_USER_NUMBER       simulated end user's number (default +48555010101)
  HARNESS_AGENT_NUMBER      agent's provisioned number (default +48600700800)
  HARNESS_QUIESCENCE_MS     idle window that ends a scenario (default 10000)
  HARNESS_POLL_INTERVAL_MS  event-log poll interval (default 250)
  HARNESS_HEALTH_TIMEOUT_MS how long to wait for /healthz before a run starts (default 30000)
  HARNESS_LOG_LEVEL         debug|info|warn|error (default info)`;

/** `report/<timestamp>-<target>/` — one directory per invocation, so runs
 * never overwrite each other's evidence. */
export function runSetDirName(target: string, now: Date): string {
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const safeTarget = target.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "run";
  return `${stamp}-${safeTarget}`;
}

async function commandList(args: ListArgs): Promise<number> {
  const loaded = await loadFromDirs(args.dirs);
  const rows = loaded.map((entry) => ({
    id: entry.scenario.id,
    category: entry.scenario.category,
    visible: String(entry.scenario.visible),
    seed: String(entry.scenario.seed),
    runs: String(entry.scenario.runsForGrading),
    timeoutMs: String(entry.scenario.timeoutMs),
    turns: String(entry.scenario.turns.length),
    assertions: String(entry.scenario.assertions.length),
  }));
  const columns: (keyof (typeof rows)[number])[] = [
    "id",
    "category",
    "visible",
    "seed",
    "runs",
    "timeoutMs",
    "turns",
    "assertions",
  ];
  const width = Object.fromEntries(
    columns.map((column) => [
      column,
      Math.max(column.length, ...rows.map((row) => row[column].length), 0),
    ]),
  ) as Record<string, number>;

  const line = (cells: string[]): string =>
    cells.map((cell, i) => cell.padEnd(width[columns[i]!]!)).join("  ").trimEnd();

  console.log(line(columns as string[]));
  console.log(line(columns.map((column) => "-".repeat(width[column]!))));
  for (const row of rows) console.log(line(columns.map((column) => row[column])));
  return 0;
}

async function commandRun(args: RunArgs): Promise<number> {
  const config = loadConfig();
  const logger = createLogger({ level: config.logLevel });
  const scenarios = await resolveTarget(args.target, args.dirs);
  const reportRoot = join(args.reportDir, runSetDirName(args.target, new Date()));

  const report = await runScenarios(scenarios, args.target, {
    config,
    logger,
    reportRoot,
    ...(args.runs !== undefined ? { runsOverride: args.runs } : {}),
  });

  await writeReport(reportRoot, report);
  logger.info("report.written", {
    json: join(reportRoot, "report.json"),
    markdown: join(reportRoot, "report.md"),
    passed: report.passed,
  });

  return report.passed ? 0 : 1;
}

export async function main(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);

  switch (parsed.command) {
    case "help":
      console.log(USAGE);
      return 0;
    case "list":
      return commandList(parsed);
    case "run":
      return commandRun(parsed);
    case "unknown":
      console.error(parsed.message);
      console.error(USAGE);
      return 1;
  }
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
