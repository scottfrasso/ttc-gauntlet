import { describe, expect, it } from "vitest";
import { computeSegments, detectCharset } from "./segments.js";

describe("detectCharset", () => {
  it("plain ASCII is GSM-7", () => {
    expect(detectCharset("Hello world")).toBe("GSM-7");
  });

  it("Polish diacritics force UCS-2", () => {
    // ą ć ę ł ń ó ś ź ż are outside the GSM-7 basic + extension tables.
    expect(detectCharset("Zażółć gęślą jaźń")).toBe("UCS-2");
  });

  it("an emoji forces UCS-2", () => {
    expect(detectCharset("hi 😀")).toBe("UCS-2");
  });

  it("GSM-7 extension characters stay GSM-7", () => {
    expect(detectCharset("price: 10€ [special] {braces} | ^ ~ \\")).toBe("GSM-7");
  });
});

describe("computeSegments — GSM-7", () => {
  it("160 septets is exactly one segment", () => {
    const info = computeSegments("a".repeat(160));
    expect(info.charset).toBe("GSM-7");
    expect(info.length).toBe(160);
    expect(info.numSegments).toBe(1);
  });

  it("161 septets rolls over to two segments at 153/segment", () => {
    const info = computeSegments("a".repeat(161));
    expect(info.charset).toBe("GSM-7");
    expect(info.length).toBe(161);
    expect(info.numSegments).toBe(2);
  });

  it("306 septets (2 * 153) is exactly two segments", () => {
    const info = computeSegments("a".repeat(306));
    expect(info.numSegments).toBe(2);
  });

  it("307 septets rolls over to three segments", () => {
    const info = computeSegments("a".repeat(307));
    expect(info.numSegments).toBe(3);
  });

  it("extension-table characters count as 2 septets each", () => {
    // 159 plain chars (159 septets) + 1 extension char (2 septets) = 161
    // septets from only 160 *characters* — proves the extension table is
    // counted correctly rather than just doing body.length.
    const body = `${"a".repeat(159)}^`;
    expect(body.length).toBe(160);
    const info = computeSegments(body);
    expect(info.charset).toBe("GSM-7");
    expect(info.length).toBe(161);
    expect(info.numSegments).toBe(2);
  });
});

describe("computeSegments — UCS-2", () => {
  it("Zażółć gęślą jaźń is UCS-2, single segment", () => {
    const info = computeSegments("Zażółć gęślą jaźń");
    expect(info.charset).toBe("UCS-2");
    expect(info.length).toBe(17);
    expect(info.numSegments).toBe(1);
  });

  it("70 UTF-16 code units is exactly one segment", () => {
    const info = computeSegments("😀".repeat(35)); // 35 * 2 = 70 code units
    expect(info.charset).toBe("UCS-2");
    expect(info.length).toBe(70);
    expect(info.numSegments).toBe(1);
  });

  it("71+ UTF-16 code units rolls over to two segments at 67/segment", () => {
    const info = computeSegments("😀".repeat(36)); // 72 code units
    expect(info.charset).toBe("UCS-2");
    expect(info.length).toBe(72);
    expect(info.numSegments).toBe(2);
  });

  it("an emoji counts as 2 UTF-16 code units", () => {
    const info = computeSegments("😀");
    expect(info.charset).toBe("UCS-2");
    expect(info.length).toBe(2);
    expect(info.numSegments).toBe(1);
  });
});
