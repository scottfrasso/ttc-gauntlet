import { createHmac } from "node:crypto";

/**
 * Twilio's X-Twilio-Signature scheme: HMAC-SHA1, keyed with the AuthToken,
 * over the full request URL followed by every POST parameter (sorted
 * alphabetically by name) concatenated as `key + value` (no separators, no
 * URL-encoding), base64-encoded. Verified against the `twilio` npm
 * package's `validateRequest` in signature.test.ts.
 */
export function computeTwilioSignature(
  authToken: string,
  url: string,
  params: Record<string, string>,
): string {
  const sortedKeys = Object.keys(params).sort();
  let data = url;
  for (const key of sortedKeys) {
    data += key + params[key];
  }
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}
