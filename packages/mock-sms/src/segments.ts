/**
 * SMS charset detection and segment-count math, per GSM 03.38 and Twilio's
 * observed behavior (see docs/contracts.md).
 *
 * - GSM-7 basic alphabet: 128 characters, 1 septet each.
 * - GSM-7 extension table (escape + char, 2 septets each): ^ { } \ [ ] ~ | €
 * - Any character outside GSM-7 (basic + extension) forces the whole body
 *   to UCS-2.
 * - Segment boundaries:
 *     GSM-7:  <=160 septets -> 1 segment; multi-segment -> 153 septets/segment
 *     UCS-2:  <=70 UTF-16 code units -> 1 segment; multi -> 67 units/segment
 *   (UCS-2 length is counted in UTF-16 code units, so an emoji outside the
 *   BMP — a surrogate pair — counts as 2, matching Twilio's own behavior.)
 */

export type Charset = "GSM-7" | "UCS-2";

export interface SegmentInfo {
  charset: Charset;
  /** Septet count for GSM-7, UTF-16 code unit count for UCS-2. */
  length: number;
  numSegments: number;
}

/** GSM 03.38 basic character set — 128 characters, 1 septet each. */
const GSM7_BASIC = new Set(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ\x1bÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà",
);

/** GSM 03.38 extension table — escape + char, 2 septets each. */
const GSM7_EXTENDED = new Set("^{}\\[~]|€");

/**
 * True if every character in `body` is representable in GSM-7 (basic or
 * extension table). Iterates by UTF-16 code unit, which is correct here:
 * every GSM-7 character (basic or extended) is a single BMP code unit, so
 * any surrogate half (i.e. any character outside the BMP, like an emoji)
 * is automatically rejected as non-GSM-7.
 */
export function isGsm7(body: string): boolean {
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i] as string;
    if (!GSM7_BASIC.has(ch) && !GSM7_EXTENDED.has(ch)) {
      return false;
    }
  }
  return true;
}

export function detectCharset(body: string): Charset {
  return isGsm7(body) ? "GSM-7" : "UCS-2";
}

/** Septet length of a body already known to be pure GSM-7. */
function gsm7SeptetLength(body: string): number {
  let length = 0;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i] as string;
    length += GSM7_EXTENDED.has(ch) ? 2 : 1;
  }
  return length;
}

export function computeSegments(body: string): SegmentInfo {
  const charset = detectCharset(body);

  if (charset === "GSM-7") {
    const length = gsm7SeptetLength(body);
    const numSegments = length <= 160 ? 1 : Math.ceil(length / 153);
    return { charset, length, numSegments: Math.max(numSegments, 1) };
  }

  const length = body.length; // UTF-16 code units
  const numSegments = length <= 70 ? 1 : Math.ceil(length / 67);
  return { charset, length, numSegments: Math.max(numSegments, 1) };
}
