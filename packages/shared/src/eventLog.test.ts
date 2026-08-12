import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { EventLog } from "./eventLog.js";

describe("EventLog", () => {
  let filePath: string;

  beforeEach(() => {
    const dir = mkdtempSync(join(tmpdir(), "gauntlet-eventlog-"));
    filePath = join(dir, "nested", "events.jsonl");
  });

  it("assigns monotonically increasing seq numbers starting at 1", () => {
    const log = new EventLog(filePath);
    const e1 = log.log("send.accepted", { a: 1 });
    const e2 = log.log("send.accepted", { a: 2 });
    const e3 = log.log("reset", {});
    expect([e1.seq, e2.seq, e3.seq]).toEqual([1, 2, 3]);
  });

  it("stamps each event with an ISO timestamp", () => {
    const log = new EventLog(filePath);
    const event = log.log("send.accepted", {});
    expect(new Date(event.ts).toISOString()).toBe(event.ts);
  });

  it("creates parent directories and appends one JSON line per event", () => {
    const log = new EventLog(filePath);
    log.log("send.accepted", { foo: "bar" });
    log.log("send.accepted", { foo: "baz" });

    const contents = readFileSync(filePath, "utf8");
    const lines = contents.trim().split("\n");
    expect(lines).toHaveLength(2);

    const parsed = lines.map((line) => JSON.parse(line));
    expect(parsed[0]).toMatchObject({ seq: 1, type: "send.accepted", data: { foo: "bar" } });
    expect(parsed[1]).toMatchObject({ seq: 2, type: "send.accepted", data: { foo: "baz" } });
  });

  it("since() returns only events with seq greater than the given value", () => {
    const log = new EventLog(filePath);
    log.log("a", {});
    log.log("b", {});
    log.log("c", {});

    expect(log.since(0).map((e) => e.type)).toEqual(["a", "b", "c"]);
    expect(log.since(1).map((e) => e.type)).toEqual(["b", "c"]);
    expect(log.since(3)).toEqual([]);
  });
});
