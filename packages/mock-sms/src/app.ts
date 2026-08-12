import { resolve } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import formbody from "@fastify/formbody";
import { EventLog, dataDir } from "@gauntlet/shared";
import { ChaosEngine } from "./chaos.js";
import { MessageStore } from "./store.js";
import { TimerRegistry } from "./webhooks.js";
import { registerPublicRoutes } from "./routes/public.js";
import { registerAdminRoutes } from "./routes/admin.js";

/**
 * Builds the mock-sms Fastify app without starting a listener, so tests
 * can drive it with `app.inject(...)`. Twilio-shaped API and admin routes
 * (see docs/contracts.md) are implemented here.
 */

export interface MockSmsConfig {
  accountSid: string;
  authToken: string;
  webhookUrl?: string;
  eventLogPath: string;
  /** Seed the chaos RNG reseeds to on install/reset absent a program. */
  defaultSeed: number;
  /** ms from accept to "sent" (default 150ms). */
  sentDelayMs: number;
  /** ms from "sent" to "delivered" (default a further 350ms). */
  deliveredDelayMs: number;
  /** Webhook delivery retry delay (default 5s). */
  retryDelayMs: number;
  /** Webhook delivery timeout before treating as failed (default 15s). */
  requestTimeoutMs: number;
}

export type BuildAppOptions = Partial<MockSmsConfig>;

const DEFAULT_ACCOUNT_SID = "AC0123456789abcdef0123456789abcdef";
const DEFAULT_AUTH_TOKEN = "f00dfeed0123456789abcdef01234567";
const DEFAULT_SEED = 1;

export interface MockSmsState {
  config: MockSmsConfig;
  eventLog: EventLog;
  store: MessageStore;
  chaos: ChaosEngine;
  timers: TimerRegistry;
  webhookUrl?: string;
}

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const config: MockSmsConfig = {
    accountSid: options.accountSid ?? process.env.SMS_ACCOUNT_SID ?? DEFAULT_ACCOUNT_SID,
    authToken: options.authToken ?? process.env.SMS_AUTH_TOKEN ?? DEFAULT_AUTH_TOKEN,
    webhookUrl: options.webhookUrl ?? process.env.MOCK_SMS_WEBHOOK_URL,
    eventLogPath: options.eventLogPath ?? resolve(dataDir(), "mock-sms-events.jsonl"),
    defaultSeed: options.defaultSeed ?? DEFAULT_SEED,
    sentDelayMs: options.sentDelayMs ?? 150,
    deliveredDelayMs: options.deliveredDelayMs ?? 350,
    retryDelayMs: options.retryDelayMs ?? 5000,
    requestTimeoutMs: options.requestTimeoutMs ?? 15000,
  };

  const app = Fastify();
  void app.register(formbody);

  const state: MockSmsState = {
    config,
    eventLog: new EventLog(config.eventLogPath),
    store: new MessageStore(),
    chaos: new ChaosEngine(config.defaultSeed),
    timers: new TimerRegistry(),
    webhookUrl: config.webhookUrl,
  };

  app.get("/healthz", async () => ({ ok: true }));

  registerPublicRoutes(app, state);
  registerAdminRoutes(app, state);

  return app;
}
