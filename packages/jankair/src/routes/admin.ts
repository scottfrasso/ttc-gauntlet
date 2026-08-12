import type { FastifyInstance } from "fastify";
import type { JankairState } from "../app.js";
import { ChaosProgramSchema } from "../chaos.js";

/**
 * Harness-only admin API (no auth) — implements docs/contracts.md's
 * "Admin APIs / jankair" section exactly. This is the scenario grader's
 * ground truth: bookings with full history, the request/chaos event log,
 * chaos installation, and reset.
 */
export function registerAdminRoutes(app: FastifyInstance, state: JankairState): void {
  app.get("/api/admin/bookings", async () => ({ bookings: state.bookings.list() }));

  app.post("/api/admin/chaos", async (request, reply) => {
    const parsed = ChaosProgramSchema.safeParse(request.body);
    if (!parsed.success) {
      await reply.code(400).send({ error: "invalid chaos program", issues: parsed.error.issues });
      return;
    }
    state.chaos.install(parsed.data);
    state.eventLog.log("chaos.program.installed", {
      seed: parsed.data.seed,
      ruleCount: parsed.data.rules?.length ?? 0,
      traps: state.chaos.traps,
    });
    await reply.code(204).send();
  });

  app.post("/api/admin/reset", async (_request, reply) => {
    // Settle any in-flight latency/stall sleep first, otherwise a reset
    // landing mid-stall leaves that request hanging.
    state.timers.cancelAll();
    state.bookings.clear();
    state.sessions.clear();
    state.chaos.clear();
    // The universe is a pure function of JANKAIR_SEED (universe.ts), so
    // "regenerates universe" needs no work — it can never have drifted.
    state.eventLog.log("reset", {});
    await reply.code(204).send();
  });

  app.get("/api/admin/events", async (request, reply) => {
    const query = request.query as { since?: string };
    const parsed = query.since !== undefined ? Number(query.since) : 0;
    // Missing or unparseable both mean "from the start" — NaN must not
    // make `event.seq > since` false for every event.
    const since = Number.isFinite(parsed) ? parsed : 0;
    await reply.send({ events: state.eventLog.since(since) });
  });
}
