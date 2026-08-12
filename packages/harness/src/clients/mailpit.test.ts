import { createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { MailpitClient } from "./mailpit.js";

/** A closed TCP port: nothing answers there, so a probe/request against
 * it fails the way a genuinely absent Mailpit does. */
async function deadPort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

describe("MailpitClient.probe", () => {
  it("returns false quickly when nothing answers (absent Mailpit)", async () => {
    const port = await deadPort();
    const client = new MailpitClient(`http://127.0.0.1:${port}`);
    const started = Date.now();
    expect(await client.probe(2000)).toBe(false);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("returns true when the messages endpoint answers", async () => {
    const server = createHttpServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ messages: [] }));
    });
    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      const client = new MailpitClient(`http://127.0.0.1:${port}`);
      expect(await client.probe()).toBe(true);
    } finally {
      server.close();
    }
  });
});

describe("MailpitClient against a fake Mailpit HTTP API", () => {
  let server: ReturnType<typeof createHttpServer> | undefined;
  let deleteCalls = 0;

  afterEach(() => {
    server?.close();
    server = undefined;
    deleteCalls = 0;
  });

  async function fakeMailpit(): Promise<MailpitClient> {
    const message = {
      ID: "msg-1",
      Subject: "Booking confirmed: JNK-A1B2C3",
      From: { Name: "", Address: "bookings@jankair.test" },
      To: [{ Name: "", Address: "anna@example.com" }],
    };
    const detail = {
      ...message,
      Text: "Reference: JNK-A1B2C3\nJA123 WAW to LIS on 2026-08-14.",
      HTML: "<p>Reference: JNK-A1B2C3</p>",
    };
    server = createHttpServer((req, res) => {
      const url = req.url ?? "/";
      if (req.method === "DELETE" && url.startsWith("/api/v1/messages")) {
        deleteCalls += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"Status":"ok"}');
        return;
      }
      if (req.method === "GET" && url === "/api/v1/messages") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ messages: [message], total: 1, unread: 0, count: 1 }));
        return;
      }
      if (req.method === "GET" && url.startsWith("/api/v1/message/msg-1")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(detail));
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
    });
    await new Promise<void>((resolveListen) => server!.listen(0, "127.0.0.1", resolveListen));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    return new MailpitClient(`http://127.0.0.1:${port}`);
  }

  it("reset() issues DELETE /api/v1/messages", async () => {
    const client = await fakeMailpit();
    await client.reset();
    expect(deleteCalls).toBe(1);
  });

  it("captureEvidence() reduces messages to {subject, to, from, snippet}", async () => {
    const client = await fakeMailpit();
    const evidence = await client.captureEvidence();
    expect(evidence).toEqual([
      {
        subject: "Booking confirmed: JNK-A1B2C3",
        to: "anna@example.com",
        from: "bookings@jankair.test",
        snippet: expect.stringContaining("JNK-A1B2C3"),
      },
    ]);
  });
});
