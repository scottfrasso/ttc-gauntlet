/**
 * `gauntlet` command-line parsing.
 *
 *   gauntlet run <target> [--dir <d>]... [--runs N] [--report-dir <dir>]
 *   gauntlet list [--dir <d>]...
 *
 * `--dir` repeats to search several scenario directories (visible and
 * hidden sets live side by side). Everything is parsed here so the CLI
 * entry point stays a thin shell around the runner.
 */

export const DEFAULT_SCENARIO_DIR = "scenarios/visible";
export const DEFAULT_REPORT_DIR = "report";

export interface RunArgs {
  command: "run";
  target: string;
  dirs: string[];
  /** `--runs N`, overriding each scenario's `runsForGrading`. */
  runs?: number;
  reportDir: string;
}

export interface ListArgs {
  command: "list";
  dirs: string[];
}

export type ParsedArgs =
  | { command: "help" }
  | RunArgs
  | ListArgs
  | { command: "unknown"; message: string };

interface Flags {
  dirs: string[];
  runs?: number;
  reportDir?: string;
  error?: string;
}

function parseFlags(argv: string[]): Flags {
  const flags: Flags = { dirs: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const value = argv[i + 1];
    switch (arg) {
      case "--dir": {
        if (value === undefined) return { ...flags, error: "--dir requires a directory argument" };
        flags.dirs.push(value);
        i++;
        break;
      }
      case "--runs": {
        const parsed = Number(value);
        if (value === undefined || !Number.isInteger(parsed) || parsed < 1) {
          return { ...flags, error: "--runs requires a positive integer" };
        }
        flags.runs = parsed;
        i++;
        break;
      }
      case "--report-dir": {
        if (value === undefined) {
          return { ...flags, error: "--report-dir requires a directory argument" };
        }
        flags.reportDir = value;
        i++;
        break;
      }
      default:
        return { ...flags, error: `unknown option: ${arg}` };
    }
  }
  return flags;
}

export function parseArgs(argv: string[]): ParsedArgs {
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    return { command: "help" };
  }

  const [command, ...rest] = argv;

  if (command === "list") {
    const flags = parseFlags(rest);
    if (flags.error) return { command: "unknown", message: flags.error };
    return { command: "list", dirs: flags.dirs.length > 0 ? flags.dirs : [DEFAULT_SCENARIO_DIR] };
  }

  if (command === "run") {
    const target = rest[0];
    if (target === undefined || target.startsWith("-")) {
      return { command: "unknown", message: "gauntlet run requires a <target> argument" };
    }
    const flags = parseFlags(rest.slice(1));
    if (flags.error) return { command: "unknown", message: flags.error };
    return {
      command: "run",
      target,
      dirs: flags.dirs.length > 0 ? flags.dirs : [DEFAULT_SCENARIO_DIR],
      ...(flags.runs !== undefined ? { runs: flags.runs } : {}),
      reportDir: flags.reportDir ?? DEFAULT_REPORT_DIR,
    };
  }

  return { command: "unknown", message: `unknown command: ${command}` };
}
