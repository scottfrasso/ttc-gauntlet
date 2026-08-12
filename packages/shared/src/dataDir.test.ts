import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { dataDir } from "./dataDir.js";

describe("dataDir", () => {
  const originalDataDir = process.env.DATA_DIR;

  afterEach(() => {
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
  });

  it("defaults to ./data resolved against the current working directory", () => {
    delete process.env.DATA_DIR;
    expect(dataDir()).toBe(resolve("data"));
  });

  it("returns DATA_DIR verbatim when set, without re-resolving it", () => {
    process.env.DATA_DIR = "/app/data";
    expect(dataDir()).toBe("/app/data");
  });
});
