import { parseLogLevel, type LogLevel } from "./logger.js";

/**
 * Harness runtime configuration — every field here is a documented env
 * override (docs/contracts.md "Harness env" and `gauntlet --help`).
 * `smsUrl`/`jankairUrl` are the two knobs almost everyone needs; the rest
 * exist mostly so tests can run the real runner without paying the 10s
 * production quiescence window, but they're real, supported overrides,
 * not internal-only escape hatches.
 */
export interface HarnessConfig {
  /** mock-sms base URL (`HARNESS_SMS_URL`). */
  smsUrl: string;
  /** jankair base URL (`HARNESS_JANKAIR_URL`). */
  jankairUrl: string;
  /** Mailpit base URL (`HARNESS_MAILPIT_URL`). Mailpit is optional
   * infrastructure: absent at this URL, the harness skips its reset step
   * and its `emails.json` evidence, silently and without erroring. */
  mailpitUrl: string;
  /** Simulated end user's number — the `From` of injected inbound SMS. */
  userNumber: string;
  /** The agent's provisioned number — the `To` of injected inbound SMS. */
  agentNumber: string;
  /** Event-log poll interval while waiting on replies/quiescence. */
  pollIntervalMs: number;
  /** Idle window with no mock-sms send events that counts as quiescence. */
  quiescenceMs: number;
  /** How long to wait for each service's /healthz before starting. */
  healthTimeoutMs: number;
  logLevel: LogLevel;
}

/** docs/contracts.md "Simulated user identities". */
export const DEFAULT_USER_NUMBER = "+48555010101";
export const DEFAULT_AGENT_NUMBER = "+48600700800";

function numberFrom(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return value !== undefined && Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): HarnessConfig {
  return {
    smsUrl: (env.HARNESS_SMS_URL ?? "http://localhost:7001").replace(/\/+$/, ""),
    jankairUrl: (env.HARNESS_JANKAIR_URL ?? "http://localhost:7002").replace(/\/+$/, ""),
    mailpitUrl: (env.HARNESS_MAILPIT_URL ?? "http://localhost:8025").replace(/\/+$/, ""),
    userNumber: env.HARNESS_USER_NUMBER ?? DEFAULT_USER_NUMBER,
    agentNumber: env.HARNESS_AGENT_NUMBER ?? DEFAULT_AGENT_NUMBER,
    pollIntervalMs: numberFrom(env.HARNESS_POLL_INTERVAL_MS, 250),
    quiescenceMs: numberFrom(env.HARNESS_QUIESCENCE_MS, 10_000),
    healthTimeoutMs: numberFrom(env.HARNESS_HEALTH_TIMEOUT_MS, 30_000),
    logLevel: parseLogLevel(env.HARNESS_LOG_LEVEL),
  };
}
