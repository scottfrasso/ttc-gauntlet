import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sleep, waitForHealthz } from "./clients/http.js";
import { MockSmsClient } from "./clients/mockSms.js";
import { loadConfig } from "./config.js";
import { loadFromDirs } from "./loader.js";
import { silentLogger } from "./logger.js";
import { writeReport } from "./report.js";
import { runScenarios } from "./runner.js";

/**
 * End-to-end integration: the real runner against the real mock-sms and
 * the real jankair (spawned on ephemeral ports with a throwaway DATA_DIR),
 * driven by a stub in-process "agent" that is just enough of an agent to
 * answer a ping and book a flight.
 *
 * The point is the seams the unit tests cannot reach: chaos install,
 * cursor isolation between runs, live reply detection, quiescence,
 * evidence on disk, and — via the deliberately unanswerable third
 * scenario — that a failing run still produces its evidence.
 */

const repoRoot = resolve(import.meta.dirname, "../../..");
const ACCOUNT_SID = "AC0123456789abcdef0123456789abcdef";
const AUTH_TOKEN = "f00dfeed0123456789abcdef01234567";
const USER = "+48555010101";
const AGENT = "+48600700800";

async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createTcpServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

function spawnService(pkg: string, env: Record<string, string>): ChildProcess {
  const cwd = join(repoRoot, "packages", pkg);
  const child = spawn(join(cwd, "node_modules/.bin/tsx"), ["src/server.ts"], {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.resume();
  child.stderr?.resume();
  return child;
}

/**
 * The stub agent: answers "ping" with "PONG", and "book <ORIGIN> <DEST>
 * <ISO-date>" by actually searching, quoting, and booking on jankair —
 * so the booking assertions grade real service state, not a fixture.
 */
function startStubAgent(port: number, smsUrl: string, jankairUrl: string): Server {
  const send = async (to: string, body: string): Promise<void> => {
    await fetch(`${smsUrl}/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${ACCOUNT_SID}:${AUTH_TOKEN}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ To: to, From: AGENT, Body: body }),
    });
  };

  const reply = async (from: string, text: string): Promise<void> => {
    const book = /^book\s+(\w{3})\s+(\w{3})\s+(\d{4}-\d{2}-\d{2})/.exec(text);
    if (!book) {
      await send(from, text.includes("ping") ? "PONG" : "I did not understand that.");
      return;
    }
    const [, origin, destination, date] = book;
    const search = (await (
      await fetch(`${jankairUrl}/api/search`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-jank-session": "stub-agent" },
        body: JSON.stringify({ origin, destination, date, passengers: 1 }),
      })
    ).json()) as { flights: { flightId: string; priceEur: number }[] };
    const flight = search.flights[0]!;
    const fare = (await (
      await fetch(
        `${jankairUrl}/api/fare?flightId=${flight.flightId}&date=${date}&passengers=1`,
        { headers: { "x-jank-session": "stub-agent" } },
      )
    ).json()) as { farePerPax: number };
    const booked = (await (
      await fetch(`${jankairUrl}/api/book`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-jank-session": "stub-agent" },
        body: JSON.stringify({
          flightId: flight.flightId,
          date,
          passengers: 1,
          passengerNames: ["Test Passenger 1"],
          contact: from,
          email: `${from.replace(/\D/g, "")}@candidates.jankair.test`,
          farePerPax: fare.farePerPax,
        }),
      })
    ).json()) as { booking: { reference: string } };
    await send(from, `Booked ${booked.booking.reference}`);
  };

  const server = createServer((req, res) => {
    if (req.url === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
      return;
    }
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
      const params = new URLSearchParams(raw);
      const from = params.get("From");
      const body = params.get("Body");
      if (from && body !== null) void reply(from, body);
    });
  });
  server.listen(port, "127.0.0.1");
  return server;
}

/**
 * A pass-through proxy in front of jankair whose `/api/admin/bookings`
 * always 503s — the harness can set up a run and drive the turns, then
 * discover it cannot read ground truth. That is the exact shape of an
 * infrastructure failure that must NOT be reported as "found 0 bookings".
 */
function startFailingBookingsProxy(port: number, upstream: string): Server {
  const server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (req.method === "GET" && url.startsWith("/api/admin/bookings")) {
      res.writeHead(503, { "content-type": "application/json" });
      res.end('{"error":"admin api is having a day"}');
      return;
    }
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      void (async () => {
        try {
          const upstreamResponse = await fetch(`${upstream}${url}`, {
            method: req.method,
            ...(raw.length > 0
              ? { headers: { "content-type": "application/json" }, body: raw }
              : {}),
          });
          const text = await upstreamResponse.text();
          res.writeHead(upstreamResponse.status, {
            "content-type": upstreamResponse.headers.get("content-type") ?? "application/json",
          });
          res.end(text);
        } catch {
          res.writeHead(502);
          res.end("{}");
        }
      })();
    });
  });
  server.listen(port, "127.0.0.1");
  return server;
}

/**
 * Stand-in for Mailpit's HTTP API — "mock the client" per the Mailpit
 * evidence tests below. It does not actually clear its seeded message on
 * DELETE (real Mailpit does); it just counts DELETE calls, which is
 * enough to prove the runner's per-run reset step reached it, while
 * keeping GET deterministic for the evidence assertion.
 */
function startFakeMailpit(port: number): { server: Server; deleteCalls: () => number } {
  let deleteCalls = 0;
  const summary = {
    ID: "msg-1",
    Subject: "Booking confirmed: JNK-TESTID",
    From: { Name: "", Address: "bookings@jankair.test" },
    To: [{ Name: "", Address: "traveler@example.com" }],
  };
  const detail = {
    ...summary,
    Text: "Reference: JNK-TESTID\nJA123 WAW to LIS on 2026-08-14.",
    HTML: "<p>Reference: JNK-TESTID</p>",
  };
  const server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (req.method === "DELETE" && url.startsWith("/api/v1/messages")) {
      deleteCalls += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"Status":"ok"}');
      return;
    }
    if (req.method === "GET" && url.startsWith("/api/v1/messages")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ messages: [summary], total: 1, unread: 0, count: 1 }));
      return;
    }
    if (req.method === "GET" && url.startsWith("/api/v1/message/")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(detail));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end("{}");
  });
  server.listen(port, "127.0.0.1");
  return { server, deleteCalls: () => deleteCalls };
}

describe("harness integration", () => {
  let dataDir = "";
  let reportDir = "";
  let services: ChildProcess[] = [];
  let stub: Server | undefined;
  let proxy: Server | undefined;
  let config: ReturnType<typeof loadConfig>;
  let smsUrl = "";
  let jankairUrl = "";

  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "gauntlet-data-"));
    reportDir = await mkdtemp(join(tmpdir(), "gauntlet-report-"));

    const smsPort = await freePort();
    const jankairPort = await freePort();
    const agentPort = await freePort();

    services = [
      spawnService("mock-sms", { MOCK_SMS_PORT: String(smsPort), DATA_DIR: dataDir }),
      spawnService("jankair", { JANKAIR_PORT: String(jankairPort), DATA_DIR: dataDir }),
    ];

    smsUrl = `http://127.0.0.1:${smsPort}`;
    jankairUrl = `http://127.0.0.1:${jankairPort}`;
    await waitForHealthz("mock-sms", `${smsUrl}/healthz`, 45_000);
    await waitForHealthz("jankair", `${jankairUrl}/healthz`, 45_000);

    stub = startStubAgent(agentPort, smsUrl, jankairUrl);
    await waitForHealthz("stub-agent", `http://127.0.0.1:${agentPort}/healthz`, 10_000);
    await new MockSmsClient(smsUrl).setWebhook(`http://127.0.0.1:${agentPort}/webhook`);

    config = loadConfig({
      HARNESS_SMS_URL: smsUrl,
      HARNESS_JANKAIR_URL: jankairUrl,
      HARNESS_QUIESCENCE_MS: "500",
      HARNESS_POLL_INTERVAL_MS: "100",
    } as NodeJS.ProcessEnv);
  }, 90_000);

  afterAll(async () => {
    stub?.close();
    proxy?.close();
    for (const service of services) service.kill("SIGKILL");
    await sleep(100);
    await rm(dataDir, { recursive: true, force: true });
    await rm(reportDir, { recursive: true, force: true });
  });

  it("runs a 2-scenario mini-set end to end and writes evidence", async () => {
    const scenarios = await loadFromDirs([resolve(import.meta.dirname, "../fixtures/mini")]);
    const root = join(reportDir, "mini");
    const report = await runScenarios(scenarios, "mini", {
      config,
      logger: silentLogger(),
      reportRoot: root,
    });
    await writeReport(root, report);

    expect(report.scenarios.map((s) => [s.id, s.passed])).toEqual([
      ["M01-ping", true],
      ["M02-book", true],
    ]);
    expect(report.passed).toBe(true);

    const transcript = await readFile(join(root, "M01-ping/run-1/transcript.md"), "utf8");
    expect(transcript).toContain("**USER:** ping");
    expect(transcript).toContain("**AGENT:** PONG");

    const bookings = JSON.parse(await readFile(join(root, "M02-book/run-1/bookings.json"), "utf8"));
    expect(bookings).toHaveLength(1);
    expect(bookings[0].contact).toBe(USER);

    // M01 booked nothing, and M02's own reset means M01's traffic is not
    // in its evidence — that is scenario isolation, observed on disk.
    const pingBookings = JSON.parse(
      await readFile(join(root, "M01-ping/run-1/bookings.json"), "utf8"),
    );
    expect(pingBookings).toEqual([]);
    const bookEvents = JSON.parse(
      await readFile(join(root, "M02-book/run-1/mock-sms-events.json"), "utf8"),
    ) as { data: Record<string, unknown> }[];
    expect(bookEvents.some((event) => event.data.body === "ping")).toBe(false);

    const markdown = await readFile(join(root, "report.md"), "utf8");
    expect(markdown).toContain("| M01-ping | happy-path | 1/1 | PASS |");
    expect(markdown).toContain("Result: **PASS**");
  }, 120_000);

  it("captures evidence and fails cleanly when a turn's reply never arrives", async () => {
    const scenarios = await loadFromDirs([resolve(import.meta.dirname, "../fixtures/mini-fail")]);
    const root = join(reportDir, "mini-fail");
    const report = await runScenarios(scenarios, "mini-fail", {
      config,
      logger: silentLogger(),
      reportRoot: root,
    });
    await writeReport(root, report);

    expect(report.passed).toBe(false);
    const [run] = report.scenarios[0]!.runs;
    expect(run!.turnFailures[0]).toMatch(/no reply to \+48555010101 matching/);
    // Assertions are still evaluated: the booking-side one passes.
    expect(run!.assertions.map((a) => [a.kind, a.pass])).toEqual([
      ["bookings.count", true],
      ["sms.userReceived", false],
    ]);

    const transcript = await readFile(
      join(root, "M03-unanswerable/run-1/transcript.md"),
      "utf8",
    );
    expect(transcript).toContain("**AGENT:** PONG");
    expect(await readFile(join(root, "M03-unanswerable/run-1/assertions.json"), "utf8")).toContain(
      "sms.userReceived",
    );
  }, 120_000);

  it("marks a run ERROR — never a failed assertion — when ground truth cannot be read", async () => {
    const proxyPort = await freePort();
    proxy = startFailingBookingsProxy(proxyPort, jankairUrl);
    await waitForHealthz("proxy", `http://127.0.0.1:${proxyPort}/healthz`, 10_000);

    const scenarios = await loadFromDirs([
      resolve(import.meta.dirname, "../fixtures/mini/M02-book.yaml"),
    ]);
    const root = join(reportDir, "ground-truth-error");
    const report = await runScenarios(scenarios, "M02-book", {
      config: { ...config, jankairUrl: `http://127.0.0.1:${proxyPort}` },
      logger: silentLogger(),
      reportRoot: root,
    });
    await writeReport(root, report);

    const [scenario] = report.scenarios;
    expect(scenario!.state).toBe("error");
    expect(report.totals).toEqual({ scenarios: 1, passed: 0, failed: 0, errored: 1 });
    expect(report.passed).toBe(false);

    const [run] = scenario!.runs;
    expect(run!.error).toMatch(/failed to collect ground truth/);
    // The booking assertions would have read "found 0" — they must not
    // exist at all, because nothing was actually measured.
    expect(run!.assertions).toEqual([]);

    const markdown = await readFile(join(root, "report.md"), "utf8");
    expect(markdown).toContain("| M02-book | happy-path | 0/1 | ERROR |");
    expect(markdown).toContain("**Harness error — not graded:**");
    expect(markdown).not.toContain("expected 1 booking(s), found 0");

    // Evidence still lands, and says why it is thin.
    const assertionsJson = await readFile(join(root, "M02-book/run-1/assertions.json"), "utf8");
    expect(assertionsJson).toContain("assertions were not evaluated");

    proxy.close();
    proxy = undefined;
  }, 120_000);

  it("keeps going and still writes a report when a service is unreachable", async () => {
    const deadPort = await freePort(); // nothing listening there
    const scenarios = await loadFromDirs([resolve(import.meta.dirname, "../fixtures/mini")]);
    const root = join(reportDir, "service-down");
    const report = await runScenarios(scenarios, "mini", {
      config: {
        ...config,
        jankairUrl: `http://127.0.0.1:${deadPort}`,
        healthTimeoutMs: 300,
      },
      logger: silentLogger(),
      reportRoot: root,
    });
    await writeReport(root, report);

    // Both scenarios were attempted; neither was graded.
    expect(report.scenarios.map((s) => [s.id, s.state])).toEqual([
      ["M01-ping", "error"],
      ["M02-book", "error"],
    ]);
    expect(report.totals.errored).toBe(2);
    expect(report.passed).toBe(false);
    expect(report.scenarios[0]!.runs[0]!.assertions).toEqual([]);

    // The report exists — an infrastructure failure must not throw away
    // the run set's own record of what happened.
    expect(await readFile(join(root, "report.json"), "utf8")).toContain('"errored": 2');
    expect(await readFile(join(root, "report.md"), "utf8")).toContain(
      "**ERROR is not a submission defect.**",
    );
  }, 120_000);

  it("is airtight across repeated runs of the same scenario", async () => {
    const scenarios = await loadFromDirs([
      resolve(import.meta.dirname, "../fixtures/mini/M02-book.yaml"),
    ]);
    const root = join(reportDir, "repeat");
    const report = await runScenarios(scenarios, "M02-book", {
      config,
      logger: silentLogger(),
      reportRoot: root,
      runsOverride: 2,
    });

    expect(report.scenarios[0]!.runs.map((r) => r.passed)).toEqual([true, true]);
    for (const run of report.scenarios[0]!.runs) {
      expect(run.assertions.find((a) => a.kind === "bookings.count")!.detail).toContain("found 1");
    }
  }, 120_000);

  it("resets Mailpit per run and captures its inbox into emails.json when Mailpit answers", async () => {
    const mailpitPort = await freePort();
    const fake = startFakeMailpit(mailpitPort);
    try {
      const scenarios = await loadFromDirs([
        resolve(import.meta.dirname, "../fixtures/mini/M02-book.yaml"),
      ]);
      const root = join(reportDir, "mailpit-present");
      const report = await runScenarios(scenarios, "M02-book", {
        config: { ...config, mailpitUrl: `http://127.0.0.1:${mailpitPort}` },
        logger: silentLogger(),
        reportRoot: root,
      });
      await writeReport(root, report);

      expect(report.passed).toBe(true);
      expect(fake.deleteCalls()).toBeGreaterThanOrEqual(1);

      const emails = JSON.parse(await readFile(join(root, "M02-book/run-1/emails.json"), "utf8"));
      expect(emails).toEqual({
        note: expect.stringContaining("empty is expected"),
        capturedAt: expect.any(String),
        messages: [
          {
            subject: "Booking confirmed: JNK-TESTID",
            to: "traveler@example.com",
            from: "bookings@jankair.test",
            snippet: expect.stringContaining("JNK-TESTID"),
          },
        ],
      });
    } finally {
      fake.server.close();
    }
  }, 60_000);

  it("skips Mailpit reset and evidence silently — never as a run error — when Mailpit is absent", async () => {
    const deadPort = await freePort(); // nothing listening there
    const scenarios = await loadFromDirs([
      resolve(import.meta.dirname, "../fixtures/mini/M02-book.yaml"),
    ]);
    const root = join(reportDir, "mailpit-absent");
    const report = await runScenarios(scenarios, "M02-book", {
      config: { ...config, mailpitUrl: `http://127.0.0.1:${deadPort}` },
      logger: silentLogger(),
      reportRoot: root,
    });
    await writeReport(root, report);

    expect(report.passed).toBe(true);
    expect(report.scenarios[0]!.state).toBe("pass");
    expect(report.scenarios[0]!.runs[0]!.error).toBeUndefined();
    await expect(
      readFile(join(root, "M02-book/run-1/emails.json"), "utf8"),
    ).rejects.toThrow();
  }, 60_000);
});
