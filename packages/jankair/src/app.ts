import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import { EventLog, dataDir } from "@gauntlet/shared";
import { ChaosEngine } from "./chaos.js";
import { Mailer, resolveMailerConfig, type EmailSender } from "./mailer.js";
import { BookingStore } from "./store.js";
import { SessionRegistry } from "./sessions.js";
import { TimerRegistry } from "./timers.js";
import { registerApiRoutes } from "./routes/api.js";
import { registerAdminRoutes } from "./routes/admin.js";

/**
 * Builds the JankAir Fastify app without starting a listener, so tests
 * can drive it with `app.inject(...)`. One process serves both halves:
 * the built Vite SPA (static + index.html fallback) and the JSON
 * API / admin API from docs/contracts.md.
 */

export interface JankairConfig {
  /** `JANKAIR_SEED` — seeds the route/fare universe (contracts.md). */
  universeSeed: number;
  eventLogPath: string;
  /** Seed the chaos RNG falls back to with no program installed. */
  defaultSeed: number;
  /** Built SPA directory; static serving is skipped when it is absent. */
  staticDir: string;
}

export type BuildAppOptions = Partial<JankairConfig> & {
  /** Overrides the real nodemailer-backed `Mailer` — unit tests inject a
   * stub here instead of relying on `JANKAIR_SMTP_DISABLE` or a live SMTP
   * connection, so test output stays free of connection noise. */
  mailer?: EmailSender;
};

const DEFAULT_UNIVERSE_SEED = 1337;
const DEFAULT_CHAOS_SEED = 1;

/**
 * Resolves `JANKAIR_SEED` into the numeric universe seed. Unset falls back
 * to `DEFAULT_UNIVERSE_SEED`; anything set but non-numeric fails loudly at
 * startup instead of silently coercing to `NaN` (which downstream `>>> 0`
 * arithmetic in `universe.ts`'s `hashSeed` would otherwise turn into seed
 * `0` with no indication anything was wrong).
 */
export function resolveUniverseSeed(raw: string | undefined): number {
  if (raw === undefined) {
    return DEFAULT_UNIVERSE_SEED;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new Error(
      `JANKAIR_SEED must be a finite number, got ${JSON.stringify(raw)}. ` +
        `Unset it to use the default (${DEFAULT_UNIVERSE_SEED}).`,
    );
  }
  return parsed;
}

export interface JankairState {
  config: JankairConfig;
  eventLog: EventLog;
  chaos: ChaosEngine;
  bookings: BookingStore;
  sessions: SessionRegistry;
  timers: TimerRegistry;
  mailer: EmailSender;
}

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const config: JankairConfig = {
    universeSeed: options.universeSeed ?? resolveUniverseSeed(process.env.JANKAIR_SEED),
    eventLogPath: options.eventLogPath ?? resolve(dataDir(), "jankair-events.jsonl"),
    defaultSeed: options.defaultSeed ?? DEFAULT_CHAOS_SEED,
    staticDir: options.staticDir ?? resolve(packageRoot, "dist-web"),
  };

  const app = Fastify();

  const state: JankairState = {
    config,
    eventLog: new EventLog(config.eventLogPath),
    chaos: new ChaosEngine(config.defaultSeed),
    bookings: new BookingStore(),
    sessions: new SessionRegistry(),
    timers: new TimerRegistry(),
    mailer: options.mailer ?? new Mailer(resolveMailerConfig()),
  };

  app.get("/healthz", async () => ({ ok: true }));

  registerApiRoutes(app, state);
  registerAdminRoutes(app, state);

  // `pnpm build` runs `vite build` before `tsc`, so dist-web exists in
  // any real deployment; unit tests build the app without it and only
  // exercise the JSON API.
  if (existsSync(config.staticDir)) {
    void app.register(fastifyStatic, { root: config.staticDir, wildcard: false });
    app.setNotFoundHandler(async (request, reply) => {
      if (request.url.startsWith("/api/")) {
        await reply.code(404).send({ error: "not_found" });
        return;
      }
      // SPA fallback: /results, /book, /confirmation, /manage are client routes.
      await reply.type("text/html").sendFile("index.html");
    });
  }

  return app;
}
