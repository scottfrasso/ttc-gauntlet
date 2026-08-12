import { describe, expect, it } from "vitest";
import twilio from "twilio";
import { computeTwilioSignature } from "./signature.js";

const AUTH_TOKEN = "f00dfeed0123456789abcdef01234567";

describe("computeTwilioSignature", () => {
  it("validates against the official twilio package (inbound-message webhook)", () => {
    const url = "http://localhost:7100/webhooks/sms";
    const params = {
      MessageSid: "SM1234567890abcdef1234567890abcd",
      AccountSid: "AC0123456789abcdef0123456789abcdef",
      From: "+48555010101",
      To: "+48600700800",
      Body: "hello there",
      NumSegments: "1",
      NumMedia: "0",
    };
    const signature = computeTwilioSignature(AUTH_TOKEN, url, params);
    expect(twilio.validateRequest(AUTH_TOKEN, signature, url, params)).toBe(true);
  });

  it("validates against the official twilio package (status callback)", () => {
    const url = "http://localhost:7100/webhooks/status";
    const params = {
      MessageStatus: "delivered",
      MessageSid: "SMabcdefabcdefabcdefabcdefabcdefab",
      To: "+48555010101",
      From: "+48600700800",
    };
    const signature = computeTwilioSignature(AUTH_TOKEN, url, params);
    expect(twilio.validateRequest(AUTH_TOKEN, signature, url, params)).toBe(true);
  });

  it("matches a frozen known-good vector (inbound-message webhook)", () => {
    // Computed once (and cross-checked against twilio.validateRequest —
    // see the test above) so this assertion survives without the twilio
    // devDependency.
    const url = "http://localhost:7100/webhooks/sms";
    const params = {
      MessageSid: "SM1234567890abcdef1234567890abcd",
      AccountSid: "AC0123456789abcdef0123456789abcdef",
      From: "+48555010101",
      To: "+48600700800",
      Body: "hello there",
      NumSegments: "1",
      NumMedia: "0",
    };
    expect(computeTwilioSignature(AUTH_TOKEN, url, params)).toBe("9aInjZ4QPTZD2LRM7Pfl/ceymqQ=");
  });

  it("matches a frozen known-good vector (status callback)", () => {
    const url = "http://localhost:7100/webhooks/status";
    const params = {
      MessageStatus: "delivered",
      MessageSid: "SMabcdefabcdefabcdefabcdefabcdefab",
      To: "+48555010101",
      From: "+48600700800",
    };
    expect(computeTwilioSignature(AUTH_TOKEN, url, params)).toBe("Gy3XHUM2Pm/02HDfQrPVbFWGQZ4=");
  });

  it("is sensitive to parameter order in the input object (still sorts alphabetically)", () => {
    const url = "http://localhost:7100/webhooks/status";
    const paramsA = { b: "2", a: "1" };
    const paramsB = { a: "1", b: "2" };
    expect(computeTwilioSignature(AUTH_TOKEN, url, paramsA)).toBe(
      computeTwilioSignature(AUTH_TOKEN, url, paramsB),
    );
  });
});
