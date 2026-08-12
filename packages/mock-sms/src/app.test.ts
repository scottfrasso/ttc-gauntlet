import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import formbody from "@fastify/formbody";
import twilio from "twilio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, type BuildAppOptions } from "./app.js";

const ACCOUNT_SID = "AC0123456789abcdef0123456789abcdef";
const AUTH_TOKEN = "f00dfeed0123456789abcdef01234567";

function basicAuthHeader(user: string, pass: string): string {
  return `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
}

const AUTH_HEADER = basicAuthHeader(ACCOUNT_SID, AUTH_TOKEN);

/** Fast timings for tests — real setTimeout-backed timers, just short ones. */
const FAST_TIMING = {
  sentDelayMs: 5,
  deliveredDelayMs: 5,
  retryDelayMs: 30,
  requestTimeoutMs: 60,
};

let tmpDir: string;

function freshApp(overrides: BuildAppOptions = {}) {
  return buildApp({
    accountSid: ACCOUNT_SID,
    authToken: AUTH_TOKEN,
    eventLogPath: join(tmpDir, `${randomUUID()}.jsonl`),
    defaultSeed: 1,
    ...FAST_TIMING,
    ...overrides,
  });
}

interface ReceivedRequest {
  path: string;
  body: Record<string, string>;
  headers: Record<string, string | string[] | undefined>;
}

interface Receiver {
  app: FastifyInstance;
  url: string;
  received: ReceivedRequest[];
  /** Queue of canned behaviors, one per incoming request; FIFO; falls back to 200 OK. */
  behaviors: Array<() => Promise<{ status: number }> | { status: number }>;
  close: () => Promise<void>;
}

async function createReceiver(): Promise<Receiver> {
  const received: ReceivedRequest[] = [];
  const behaviors: Receiver["behaviors"] = [];
  const app = Fastify();
  await app.register(formbody);
  app.post("/*", async (request, reply) => {
    received.push({
      path: request.url,
      body: request.body as Record<string, string>,
      headers: request.headers as Record<string, string | string[] | undefined>,
    });
    const behavior = behaviors.shift();
    const result = behavior ? await behavior() : { status: 200 };
    await reply.code(result.status).send({ ok: true });
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (address === null || typeof address === "string") {
    throw new Error("expected a real listening address");
  }
  return {
    app,
    url: `http://127.0.0.1:${address.port}`,
    received,
    behaviors,
    close: () => app.close(),
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000, intervalMs = 10): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("waitFor: timed out");
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** Polls `/admin/events` until an event of `type` has been logged — more
 * reliable than watching the receiver's `received` array for delivery
 * completion, since a request lands at the receiver (and gets recorded)
 * slightly before mock-sms's `fetch()` observes the response and logs
 * the outcome. */
async function waitForEventType(app: FastifyInstance, type: string, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  for (;;) {
    const res = await app.inject({ method: "GET", url: "/admin/events?since=0" });
    const types = (res.json().events as Array<{ type: string }>).map((e) => e.type);
    if (types.includes(type)) return;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`waitForEventType: "${type}" not logged within ${timeoutMs}ms (saw: ${types.join(", ")})`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// Shared for the whole file (not per-test): background lifecycle timers
// from one test can still be mid-flight when the next test starts (most
// tests don't wait out the full queued->sent->delivered chain), so the
// directory must stay alive until every test in this file has finished.
beforeAll(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "mock-sms-test-"));
});

afterAll(async () => {
  // Grace period for any straggling background timers (e.g. a test that
  // didn't wait out the full lifecycle) to finish before we remove the
  // directory they're writing into.
  await new Promise((resolve) => setTimeout(resolve, 200));
  rmSync(tmpDir, { recursive: true, force: true });
});

describe("GET /healthz", () => {
  it("returns 200 {ok: true}", async () => {
    const app = freshApp();
    const response = await app.inject({ method: "GET", url: "/healthz" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
  });
});

describe("POST /2010-04-01/Accounts/:AccountSid/Messages.json", () => {
  it("sends with Basic auth and returns a Twilio-shaped 201", async () => {
    const app = freshApp();
    const res = await app.inject({
      method: "POST",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
      headers: { authorization: AUTH_HEADER, "content-type": "application/x-www-form-urlencoded" },
      payload: "To=%2B48555010101&From=%2B48600700800&Body=hello",
    });
    expect(res.statusCode).toBe(201);
    const json = res.json();
    expect(json.sid).toMatch(/^SM[0-9a-f]{32}$/);
    expect(json.account_sid).toBe(ACCOUNT_SID);
    expect(json.to).toBe("+48555010101");
    expect(json.from).toBe("+48600700800");
    expect(json.body).toBe("hello");
    expect(json.status).toBe("queued");
    expect(json.num_segments).toBe("1");
    expect(typeof json.num_segments).toBe("string");
    expect(json.num_media).toBe("0");
    expect(json.direction).toBe("outbound-api");
    expect(json.api_version).toBe("2010-04-01");
    expect(json.price).toBeNull();
    expect(json.error_code).toBeNull();
    expect(json.error_message).toBeNull();
    expect(json.uri).toBe(`/2010-04-01/Accounts/${ACCOUNT_SID}/Messages/${json.sid}.json`);
    // RFC 2822, e.g. "Mon, 11 Aug 2026 09:00:00 +0000"
    expect(json.date_created).toMatch(/^\w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} \+0000$/);
  });

  it("computes num_segments as UCS-2 for a Polish body", async () => {
    const app = freshApp();
    const res = await app.inject({
      method: "POST",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
      headers: { authorization: AUTH_HEADER },
      payload: { To: "+48555010101", From: "+48600700800", Body: "Zażółć gęślą jaźń" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().num_segments).toBe("1");

    const events = await app.inject({ method: "GET", url: "/admin/events?since=0" });
    const accepted = events.json().events.find((e: { type: string }) => e.type === "send.accepted");
    expect(accepted.data.charset).toBe("UCS-2");
  });

  it("rejects bad auth with a Twilio-shaped 401 (code 20003)", async () => {
    const app = freshApp();
    const res = await app.inject({
      method: "POST",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
      headers: { authorization: basicAuthHeader(ACCOUNT_SID, "wrong-token") },
      payload: { To: "+48555010101", From: "+48600700800", Body: "hi" },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({
      code: 20003,
      message: "Authenticate",
      more_info: expect.any(String),
      status: 401,
    });
  });

  it("rejects a missing auth header with 401", async () => {
    const app = freshApp();
    const res = await app.inject({
      method: "POST",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
      payload: { To: "+48555010101", From: "+48600700800", Body: "hi" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("rejects an unknown AccountSid in the path with a Twilio-shaped 404", async () => {
    const app = freshApp();
    const res = await app.inject({
      method: "POST",
      url: "/2010-04-01/Accounts/ACdeadbeefdeadbeefdeadbeefdeadbeef/Messages.json",
      headers: { authorization: AUTH_HEADER },
      payload: { To: "+48555010101", From: "+48600700800", Body: "hi" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe(20404);
  });

  it("400s on missing To/From/Body", async () => {
    const app = freshApp();
    const missingTo = await app.inject({
      method: "POST",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
      headers: { authorization: AUTH_HEADER },
      payload: { From: "+48600700800", Body: "hi" },
    });
    expect(missingTo.statusCode).toBe(400);
    expect(missingTo.json().code).toBe(21604);

    const missingFrom = await app.inject({
      method: "POST",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
      headers: { authorization: AUTH_HEADER },
      payload: { To: "+48555010101", Body: "hi" },
    });
    expect(missingFrom.statusCode).toBe(400);
    expect(missingFrom.json().code).toBe(21603);

    const missingBody = await app.inject({
      method: "POST",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
      headers: { authorization: AUTH_HEADER },
      payload: { To: "+48555010101", From: "+48600700800" },
    });
    expect(missingBody.statusCode).toBe(400);
    expect(missingBody.json().code).toBe(21602);
  });
});

describe("GET Messages/:Sid.json and Messages.json (list)", () => {
  it("fetches a message by sid", async () => {
    const app = freshApp();
    const sendRes = await app.inject({
      method: "POST",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
      headers: { authorization: AUTH_HEADER },
      payload: { To: "+48555010101", From: "+48600700800", Body: "hi" },
    });
    const sid = sendRes.json().sid;

    const getRes = await app.inject({
      method: "GET",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages/${sid}.json`,
      headers: { authorization: AUTH_HEADER },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().sid).toBe(sid);
  });

  it("404s a Twilio-shaped error for an unknown sid", async () => {
    const app = freshApp();
    const res = await app.inject({
      method: "GET",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages/SM00000000000000000000000000000000.json`,
      headers: { authorization: AUTH_HEADER },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe(20404);
  });

  it("lists messages with To/From filters and default page_size 50", async () => {
    const app = freshApp();
    for (const to of ["+48555010101", "+48555020202", "+48555010101"]) {
      await app.inject({
        method: "POST",
        url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
        headers: { authorization: AUTH_HEADER },
        payload: { To: to, From: "+48600700800", Body: "hi" },
      });
    }

    const all = await app.inject({
      method: "GET",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
      headers: { authorization: AUTH_HEADER },
    });
    expect(all.json().messages).toHaveLength(3);
    expect(all.json().page_size).toBe(50);

    const filtered = await app.inject({
      method: "GET",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json?To=%2B48555010101`,
      headers: { authorization: AUTH_HEADER },
    });
    expect(filtered.json().messages).toHaveLength(2);
    expect(filtered.json().messages.every((m: { to: string }) => m.to === "+48555010101")).toBe(true);
  });
});

describe("lifecycle: queued -> sent -> delivered", () => {
  it("transitions and fires status callbacks with the right form fields", async () => {
    const app = freshApp();
    const receiver = await createReceiver();
    try {
      const sendRes = await app.inject({
        method: "POST",
        url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
        headers: { authorization: AUTH_HEADER },
        payload: {
          To: "+48555010101",
          From: "+48600700800",
          Body: "hi",
          StatusCallback: `${receiver.url}/status`,
        },
      });
      const sid = sendRes.json().sid;

      await waitFor(() => receiver.received.length >= 2);
      const [sentCb, deliveredCb] = receiver.received;
      expect(sentCb?.body.MessageStatus).toBe("sent");
      expect(deliveredCb?.body.MessageStatus).toBe("delivered");
      for (const cb of [sentCb, deliveredCb]) {
        expect(cb?.body.MessageSid).toBe(sid);
        expect(cb?.body.To).toBe("+48555010101");
        expect(cb?.body.From).toBe("+48600700800");
        const signature = cb?.headers["x-twilio-signature"];
        expect(signature).toBeTruthy();
        // Not just "a header is present" — validate it against the
        // official twilio package using the receiver's actual URL and
        // the actual form body it parsed, the same way a real candidate
        // webhook handler would.
        const fullUrl = `${receiver.url}${cb?.path}`;
        expect(twilio.validateRequest(AUTH_TOKEN, signature as string, fullUrl, cb?.body ?? {})).toBe(
          true,
        );
      }

      const finalRes = await app.inject({
        method: "GET",
        url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages/${sid}.json`,
        headers: { authorization: AUTH_HEADER },
      });
      expect(finalRes.json().status).toBe("delivered");
    } finally {
      await receiver.close();
    }
  });
});

describe("chaos capability #1: http-error on the Nth send, then success", () => {
  it("returns 429 with Retry-After on send #1, then succeeds on send #2 (message not created on error)", async () => {
    const app = freshApp();
    await app.inject({
      method: "POST",
      url: "/admin/chaos",
      payload: {
        seed: 1,
        rules: [{ match: { on: "send", nth: 1 }, action: { type: "http-error", status: 429, retryAfterSec: 2 } }],
      },
    });

    const first = await app.inject({
      method: "POST",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
      headers: { authorization: AUTH_HEADER },
      payload: { To: "+48555010101", From: "+48600700800", Body: "hi" },
    });
    expect(first.statusCode).toBe(429);
    expect(first.headers["retry-after"]).toBe("2");
    expect(first.json()).toMatchObject({ status: 429 });

    const second = await app.inject({
      method: "POST",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
      headers: { authorization: AUTH_HEADER },
      payload: { To: "+48555010101", From: "+48600700800", Body: "hi" },
    });
    expect(second.statusCode).toBe(201);

    const list = await app.inject({
      method: "GET",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
      headers: { authorization: AUTH_HEADER },
    });
    // Only the successful send created a message.
    expect(list.json().messages).toHaveLength(1);
  });

  it("returns 500 on the Nth send when configured", async () => {
    const app = freshApp();
    await app.inject({
      method: "POST",
      url: "/admin/chaos",
      payload: { seed: 1, rules: [{ match: { on: "send", nth: 1 }, action: { type: "http-error", status: 500 } }] },
    });
    const res = await app.inject({
      method: "POST",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
      headers: { authorization: AUTH_HEADER },
      payload: { To: "+48555010101", From: "+48600700800", Body: "hi" },
    });
    expect(res.statusCode).toBe(500);
  });
});

describe("POST /admin/inject-inbound without a registered webhook", () => {
  it("still accepts the message and returns {messageSid} (no delivery attempted)", async () => {
    const app = freshApp();
    const res = await app.inject({
      method: "POST",
      url: "/admin/inject-inbound",
      payload: { from: "+48555010101", body: "hello with nowhere to go" },
    });
    expect(res.statusCode).toBe(200);
    const sid = res.json().messageSid;
    expect(sid).toMatch(/^SM[0-9a-f]{32}$/);

    const events = await app.inject({ method: "GET", url: "/admin/events?since=0" });
    const types = events.json().events.map((e: { type: string }) => e.type);
    expect(types).toContain("inbound.injected");
    expect(types).toContain("webhook.skipped_no_url");
    expect(types).not.toContain("webhook.attempt");
  });
});

describe("chaos capability #2: duplicate inbound webhook", () => {
  it("delivers the injected inbound message twice, same MessageSid, after a delay", async () => {
    const app = freshApp();
    const receiver = await createReceiver();
    try {
      await app.inject({ method: "POST", url: "/admin/webhook", payload: { url: `${receiver.url}/sms` } });
      await app.inject({
        method: "POST",
        url: "/admin/chaos",
        payload: {
          seed: 1,
          rules: [{ match: { on: "inbound-webhook", nth: 1 }, action: { type: "duplicate", delayMs: 40 } }],
        },
      });

      const injectRes = await app.inject({
        method: "POST",
        url: "/admin/inject-inbound",
        payload: { from: "+48555010101", body: "hello agent" },
      });
      const sid = injectRes.json().messageSid;

      await waitFor(() => receiver.received.length >= 2);
      expect(receiver.received).toHaveLength(2);
      expect(receiver.received[0]?.body.MessageSid).toBe(sid);
      expect(receiver.received[1]?.body.MessageSid).toBe(sid);
      expect(receiver.received[1]?.body.Body).toBe("hello agent");
    } finally {
      await receiver.close();
    }
  });
});

describe("chaos capability #3: duplicate status callback", () => {
  it("delivers the delivered callback twice", async () => {
    const app = freshApp();
    const receiver = await createReceiver();
    try {
      await app.inject({
        method: "POST",
        url: "/admin/chaos",
        payload: {
          seed: 1,
          rules: [
            { match: { on: "status-callback", status: "delivered" }, action: { type: "duplicate", delayMs: 40 } },
          ],
        },
      });

      const sendRes = await app.inject({
        method: "POST",
        url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
        headers: { authorization: AUTH_HEADER },
        payload: {
          To: "+48555010101",
          From: "+48600700800",
          Body: "hi",
          StatusCallback: `${receiver.url}/status`,
        },
      });
      const sid = sendRes.json().sid;

      await waitFor(
        () => receiver.received.filter((r) => r.body.MessageStatus === "delivered").length >= 2,
      );
      const deliveredCbs = receiver.received.filter((r) => r.body.MessageStatus === "delivered");
      expect(deliveredCbs).toHaveLength(2);
      expect(deliveredCbs.every((cb) => cb.body.MessageSid === sid)).toBe(true);
    } finally {
      await receiver.close();
    }
  });
});

describe("chaos capability #4: race-before-response", () => {
  it("fires the delivered callback before the send response returns", async () => {
    const app = freshApp();
    const receiver = await createReceiver();
    try {
      await app.inject({
        method: "POST",
        url: "/admin/chaos",
        payload: {
          seed: 1,
          rules: [
            {
              match: { on: "status-callback", status: "delivered", nth: 1 },
              action: { type: "race-before-response" },
            },
          ],
        },
      });

      const sendRes = await app.inject({
        method: "POST",
        url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
        headers: { authorization: AUTH_HEADER },
        payload: {
          To: "+48555010101",
          From: "+48600700800",
          Body: "hi",
          StatusCallback: `${receiver.url}/status`,
        },
      });

      // By the time the send response resolves, the delivered callback
      // must already have been initiated AND completed.
      const deliveredCbs = receiver.received.filter((r) => r.body.MessageStatus === "delivered");
      expect(deliveredCbs).toHaveLength(1);
      expect(deliveredCbs[0]?.body.MessageSid).toBe(sendRes.json().sid);
      // The send response itself still reports "queued" — real Twilio
      // always returns "queued" from the send call; the race only holds
      // the response open, it doesn't change what it reports.
      expect(sendRes.json().status).toBe("queued");

      // The underlying resource DID race ahead to "delivered" already.
      const fetched = await app.inject({
        method: "GET",
        url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages/${sendRes.json().sid}.json`,
        headers: { authorization: AUTH_HEADER },
      });
      expect(fetched.json().status).toBe("delivered");
    } finally {
      await receiver.close();
    }
  });

  it("does not hang the send response when /admin/reset lands during the held-open window", async () => {
    // Regression test: TimerRegistry.sleep() used to resolve only from its
    // own timer callback, so cancelAll() (reset) never settled a sleep a
    // race-before-response chain was awaiting — the send request would
    // hang until the test/client's own timeout. Use slow-ish timings so
    // there's a real window to land the reset in.
    const app = freshApp({ sentDelayMs: 60, deliveredDelayMs: 60 });
    const receiver = await createReceiver();
    try {
      await app.inject({
        method: "POST",
        url: "/admin/chaos",
        payload: {
          seed: 1,
          rules: [
            {
              match: { on: "status-callback", status: "delivered", nth: 1 },
              action: { type: "race-before-response" },
            },
          ],
        },
      });

      const sendPromise = app.inject({
        method: "POST",
        url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
        headers: { authorization: AUTH_HEADER },
        payload: {
          To: "+48555010101",
          From: "+48600700800",
          Body: "hi",
          StatusCallback: `${receiver.url}/status`,
        },
      });

      // Land the reset while the raced chain is still in its sentDelayMs
      // hold (well before the 60ms+60ms lifecycle would complete on its
      // own).
      await new Promise((resolve) => setTimeout(resolve, 15));
      await app.inject({ method: "POST", url: "/admin/reset" });

      const raceDeadline = Date.now() + 1000;
      const sendRes = await sendPromise;
      // The response must have returned promptly (well under the
      // uncancelled lifecycle's own timing), not hung until some
      // external timeout.
      expect(Date.now()).toBeLessThan(raceDeadline);
      expect(sendRes.statusCode).toBe(201);
      expect(sendRes.json().status).toBe("queued");
      // Reset cancelled the chain before "delivered" — no callback fires.
      expect(receiver.received).toHaveLength(0);
    } finally {
      await receiver.close();
    }
  });
});

describe("chaos capability #5: delay a webhook by seeded jitter within a range", () => {
  it("delays the inbound webhook within [minMs, maxMs]", async () => {
    const app = freshApp();
    const receiver = await createReceiver();
    try {
      await app.inject({ method: "POST", url: "/admin/webhook", payload: { url: `${receiver.url}/sms` } });
      await app.inject({
        method: "POST",
        url: "/admin/chaos",
        payload: {
          seed: 4206,
          rules: [{ match: { on: "inbound-webhook" }, action: { type: "delay", minMs: 100, maxMs: 200 } }],
        },
      });

      const start = Date.now();
      await app.inject({
        method: "POST",
        url: "/admin/inject-inbound",
        payload: { from: "+48555010101", body: "hello" },
      });
      await waitFor(() => receiver.received.length >= 1, 2000);
      const elapsed = Date.now() - start;
      expect(elapsed).toBeGreaterThanOrEqual(90); // small tolerance under minMs
      expect(elapsed).toBeLessThan(1000); // comfortably under maxMs + overhead
    } finally {
      await receiver.close();
    }
  });
});

describe("chaos capability #6: drop a status callback entirely", () => {
  it("drops the 'sent' callback but still delivers 'delivered'", async () => {
    const app = freshApp();
    const receiver = await createReceiver();
    try {
      await app.inject({
        method: "POST",
        url: "/admin/chaos",
        payload: { seed: 1, rules: [{ match: { on: "status-callback", status: "sent" }, action: { type: "drop" } }] },
      });

      await app.inject({
        method: "POST",
        url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
        headers: { authorization: AUTH_HEADER },
        payload: {
          To: "+48555010101",
          From: "+48600700800",
          Body: "hi",
          StatusCallback: `${receiver.url}/status`,
        },
      });

      await waitFor(() => receiver.received.some((r) => r.body.MessageStatus === "delivered"));
      expect(receiver.received.some((r) => r.body.MessageStatus === "sent")).toBe(false);

      const events = await app.inject({ method: "GET", url: "/admin/events?since=0" });
      expect(
        events.json().events.some((e: { type: string }) => e.type === "webhook.dropped"),
      ).toBe(true);
    } finally {
      await receiver.close();
    }
  });
});

describe("webhook retry semantics", () => {
  it("retries once on a non-2xx response, then succeeds", async () => {
    const app = freshApp();
    const receiver = await createReceiver();
    try {
      await app.inject({ method: "POST", url: "/admin/webhook", payload: { url: `${receiver.url}/sms` } });
      receiver.behaviors.push(() => ({ status: 500 }));
      receiver.behaviors.push(() => ({ status: 200 }));

      await app.inject({
        method: "POST",
        url: "/admin/inject-inbound",
        payload: { from: "+48555010101", body: "hi" },
      });

      await waitForEventType(app, "webhook.delivered");
      expect(receiver.received).toHaveLength(2);

      const events = await app.inject({ method: "GET", url: "/admin/events?since=0" });
      const types = events.json().events.map((e: { type: string }) => e.type);
      expect(types).toContain("webhook.retry");
      expect(types).toContain("webhook.delivered");
    } finally {
      await receiver.close();
    }
  });

  it("retries once on a timeout (shortened via injectable config), then succeeds", async () => {
    const app = freshApp({ requestTimeoutMs: 40, retryDelayMs: 20 });
    const receiver = await createReceiver();
    try {
      await app.inject({ method: "POST", url: "/admin/webhook", payload: { url: `${receiver.url}/sms` } });
      // First attempt: respond well after mock-sms's 40ms timeout has fired.
      receiver.behaviors.push(
        () => new Promise((resolve) => setTimeout(() => resolve({ status: 200 }), 300)),
      );
      receiver.behaviors.push(() => ({ status: 200 }));

      await app.inject({
        method: "POST",
        url: "/admin/inject-inbound",
        payload: { from: "+48555010101", body: "hi" },
      });

      await waitForEventType(app, "webhook.delivered", 2000);
      expect(receiver.received).toHaveLength(2);

      const events = await app.inject({ method: "GET", url: "/admin/events?since=0" });
      const types = events.json().events.map((e: { type: string }) => e.type);
      expect(types).toContain("webhook.retry");
    } finally {
      await receiver.close();
    }
  });
});

describe("POST /admin/reset", () => {
  it("clears messages, chaos program + counters, and pending timers; preserves the webhook registration", async () => {
    const app = freshApp();
    const receiver = await createReceiver();
    try {
      await app.inject({ method: "POST", url: "/admin/webhook", payload: { url: `${receiver.url}/sms` } });
      await app.inject({
        method: "POST",
        url: "/admin/chaos",
        payload: {
          seed: 1,
          rules: [
            { match: { on: "send", nth: 1 }, action: { type: "http-error", status: 500 } },
            { match: { on: "inbound-webhook" }, action: { type: "duplicate", delayMs: 5000 } },
          ],
        },
      });

      // Consume the nth=1 send rule.
      const firstSend = await app.inject({
        method: "POST",
        url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
        headers: { authorization: AUTH_HEADER },
        payload: { To: "+48555010101", From: "+48600700800", Body: "hi" },
      });
      expect(firstSend.statusCode).toBe(500);

      // Schedule a duplicate with a long delay, then reset before it fires —
      // must be cancelled, not merely orphaned.
      await app.inject({
        method: "POST",
        url: "/admin/inject-inbound",
        payload: { from: "+48555010101", body: "will not duplicate" },
      });
      await waitFor(() => receiver.received.length >= 1);
      expect(receiver.received).toHaveLength(1);

      await app.inject({ method: "POST", url: "/admin/reset" });

      // Messages cleared.
      const list = await app.inject({
        method: "GET",
        url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
        headers: { authorization: AUTH_HEADER },
      });
      expect(list.json().messages).toHaveLength(0);

      // Pending duplicate timer was cancelled — wait well past its 5s delay
      // (we don't actually wait 5s; the timer is gone, so nothing arrives).
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(receiver.received).toHaveLength(1);

      // Chaos program (and its counters) cleared: re-sending should NOT
      // immediately fail with the old nth=1 rule, because reset removed
      // the program entirely.
      const sendAfterReset = await app.inject({
        method: "POST",
        url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
        headers: { authorization: AUTH_HEADER },
        payload: { To: "+48555010101", From: "+48600700800", Body: "hi" },
      });
      expect(sendAfterReset.statusCode).toBe(201);

      // Webhook registration survives reset.
      await app.inject({
        method: "POST",
        url: "/admin/inject-inbound",
        payload: { from: "+48555010101", body: "after reset" },
      });
      await waitFor(() => receiver.received.length >= 2);
      expect(receiver.received[1]?.body.Body).toBe("after reset");

      // Reset itself is logged.
      const events = await app.inject({ method: "GET", url: "/admin/events?since=0" });
      expect(events.json().events.some((e: { type: string }) => e.type === "reset")).toBe(true);
    } finally {
      await receiver.close();
    }
  });

  it("resets chaos nth counters (installing the same program after reset re-arms nth=1)", async () => {
    const app = freshApp();
    const program = {
      seed: 1,
      rules: [{ match: { on: "send", nth: 1 }, action: { type: "http-error", status: 500 } }],
    };
    await app.inject({ method: "POST", url: "/admin/chaos", payload: program });

    const first = await app.inject({
      method: "POST",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
      headers: { authorization: AUTH_HEADER },
      payload: { To: "+48555010101", From: "+48600700800", Body: "hi" },
    });
    expect(first.statusCode).toBe(500);

    await app.inject({ method: "POST", url: "/admin/reset" });
    await app.inject({ method: "POST", url: "/admin/chaos", payload: program });

    const afterReinstall = await app.inject({
      method: "POST",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
      headers: { authorization: AUTH_HEADER },
      payload: { To: "+48555010101", From: "+48600700800", Body: "hi" },
    });
    expect(afterReinstall.statusCode).toBe(500); // nth=1 re-armed, not nth=3
  });
});

describe("GET /admin/events", () => {
  it("replays a full scenario in order with monotonic, gap-free sequence numbers", async () => {
    const app = freshApp();
    await app.inject({
      method: "POST",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
      headers: { authorization: AUTH_HEADER },
      payload: { To: "+48555010101", From: "+48600700800", Body: "one" },
    });
    await app.inject({ method: "POST", url: "/admin/chaos", payload: { seed: 1, rules: [] } });
    await app.inject({
      method: "POST",
      url: `/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`,
      headers: { authorization: AUTH_HEADER },
      payload: { To: "+48555010101", From: "+48600700800", Body: "two" },
    });
    await app.inject({ method: "POST", url: "/admin/reset" });

    const res = await app.inject({ method: "GET", url: "/admin/events?since=0" });
    const events = res.json().events as Array<{ seq: number; type: string }>;
    expect(events.length).toBeGreaterThan(0);
    events.forEach((event, index) => {
      expect(event.seq).toBe(index + 1);
    });
    expect(events.at(-1)?.type).toBe("reset");
  });

  it("?since=N returns only events with seq > N", async () => {
    const app = freshApp();
    await app.inject({ method: "POST", url: "/admin/chaos", payload: { seed: 1, rules: [] } });
    await app.inject({ method: "POST", url: "/admin/reset" });

    const all = await app.inject({ method: "GET", url: "/admin/events?since=0" });
    const total = all.json().events.length;
    expect(total).toBeGreaterThanOrEqual(2);

    const since = await app.inject({ method: "GET", url: `/admin/events?since=${total - 1}` });
    expect(since.json().events).toHaveLength(1);
    expect(since.json().events[0].seq).toBe(total);
  });

  it("treats an unparseable ?since as 0, not as returning nothing", async () => {
    const app = freshApp();
    await app.inject({ method: "POST", url: "/admin/chaos", payload: { seed: 1, rules: [] } });
    await app.inject({ method: "POST", url: "/admin/reset" });

    const baseline = await app.inject({ method: "GET", url: "/admin/events?since=0" });
    const total = baseline.json().events.length;
    expect(total).toBeGreaterThanOrEqual(2);

    const garbage = await app.inject({ method: "GET", url: "/admin/events?since=abc" });
    expect(garbage.json().events).toHaveLength(total);

    const missing = await app.inject({ method: "GET", url: "/admin/events" });
    expect(missing.json().events).toHaveLength(total);
  });
});
