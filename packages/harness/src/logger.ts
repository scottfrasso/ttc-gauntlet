/**
 * Structured JSONL logging to stdout — the harness logs the way candidate
 * agents are expected to log. Hand-rolled rather than pino-based: the repo
 * has no logging dependency and one line of JSON per event needs no
 * library.
 *
 * `gauntlet list` is the one command that prints a human table instead —
 * it is a terminal query, not a run.
 */

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface Logger {
  level: LogLevel;
  debug(event: string, fields?: Record<string, unknown>): void;
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
  /** Returns a logger that stamps `bindings` onto every line it writes. */
  child(bindings: Record<string, unknown>): Logger;
}

export interface LoggerOptions {
  level?: LogLevel;
  bindings?: Record<string, unknown>;
  write?: (line: string) => void;
  now?: () => Date;
}

function rank(level: LogLevel): number {
  return LOG_LEVELS.indexOf(level);
}

export function parseLogLevel(value: string | undefined, fallback: LogLevel = "info"): LogLevel {
  return (LOG_LEVELS as readonly string[]).includes(value ?? "") ? (value as LogLevel) : fallback;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const level = options.level ?? "info";
  const bindings = options.bindings ?? {};
  const write = options.write ?? ((line: string) => process.stdout.write(`${line}\n`));
  const now = options.now ?? (() => new Date());

  const emit = (lineLevel: LogLevel, event: string, fields?: Record<string, unknown>): void => {
    if (rank(lineLevel) < rank(level)) return;
    write(
      JSON.stringify({
        ts: now().toISOString(),
        level: lineLevel,
        event,
        ...bindings,
        ...fields,
      }),
    );
  };

  return {
    level,
    debug: (event, fields) => emit("debug", event, fields),
    info: (event, fields) => emit("info", event, fields),
    warn: (event, fields) => emit("warn", event, fields),
    error: (event, fields) => emit("error", event, fields),
    child: (extra) => createLogger({ ...options, level, bindings: { ...bindings, ...extra } }),
  };
}

/** A logger that swallows everything — for tests and library embedding. */
export function silentLogger(): Logger {
  return createLogger({ level: "error", write: () => {} });
}
