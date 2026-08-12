/**
 * Scenario patterns are authored as strings in YAML, and both
 * docs/contracts.md and the visible set use Python/RE2-style inline flags
 * (`"(?i)refund"`). JavaScript's RegExp has no inline flag syntax, so a
 * leading flag group is lifted into the constructor's flags argument.
 * Anything else is passed through untouched.
 */

const LEADING_FLAGS_RE = /^\(\?([ims]+)\)/;

export function compilePattern(pattern: string): RegExp {
  const match = LEADING_FLAGS_RE.exec(pattern);
  if (!match) return new RegExp(pattern);
  return new RegExp(pattern.slice(match[0].length), match[1]);
}
