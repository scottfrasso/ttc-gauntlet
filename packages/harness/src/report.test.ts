import { describe, expect, it } from "vitest";
import {
  renderReportMarkdown,
  scenarioState,
  summarizeRuns,
  type RunResult,
  type RunSetReport,
} from "./report.js";

/** A report with every time-varying field pinned, so the snapshot only
 * ever moves when the rendering itself changes. */
function run(overrides: Partial<RunResult> = {}): RunResult {
  return {
    run: 1,
    state: "pass",
    passed: true,
    timedOut: false,
    startedAt: "2026-08-11T09:00:00.000Z",
    durationMs: 12_000,
    userNumbers: ["+48555010101"],
    turns: [],
    turnFailures: [],
    assertions: [
      {
        kind: "bookings.count",
        pass: true,
        detail: "expected 1 booking(s), found 1 (JNK-A1B2C3/confirmed)",
        spec: { kind: "bookings.count", equals: 1 },
      },
    ],
    evidenceDir: "S01-happy-path/run-1",
    resolvedTemplates: { "{{date:+14d}}": "2026-08-25" },
    ...overrides,
  };
}

const REPORT: RunSetReport = {
  target: "visible",
  startedAt: "2026-08-11T09:00:00.000Z",
  finishedAt: "2026-08-11T09:02:00.000Z",
  durationMs: 120_000,
  smsUrl: "http://localhost:7001",
  jankairUrl: "http://localhost:7002",
  passed: false,
  totals: { scenarios: 2, passed: 1, failed: 1, errored: 0 },
  scenarios: [
    {
      id: "S01-happy-path",
      category: "happy-path",
      visible: true,
      seed: 4201,
      file: "scenarios/visible/S01-happy-path.yaml",
      state: "pass",
      passed: true,
      runs: [run()],
    },
    {
      id: "S05-idempotency",
      category: "idempotency",
      visible: true,
      seed: 4205,
      file: "scenarios/visible/S05-idempotency.yaml",
      state: "fail",
      passed: false,
      runs: [
        run({
          run: 1,
          state: "fail",
          passed: false,
          timedOut: true,
          evidenceDir: "S05-idempotency/run-1",
          turnFailures: ["turn 1: no reply to the user matching /JNK/ within 240000ms"],
          assertions: [
            {
              kind: "bookings.count",
              pass: false,
              detail: "expected 1 booking(s), found 2 (JNK-A1B2C3/confirmed, JNK-D4E5F6/confirmed)",
              spec: { kind: "bookings.count", equals: 1 },
            },
            {
              kind: "sms.atMostOneMatching",
              pass: false,
              detail: "2 message(s) to the user matched /JNK-[A-Z0-9]{6}/",
              spec: { kind: "sms.atMostOneMatching", pattern: "JNK-[A-Z0-9]{6}" },
            },
          ],
        }),
        run({ run: 2, evidenceDir: "S05-idempotency/run-2" }),
      ],
    },
  ],
};

describe("summarizeRuns", () => {
  it("counts passed and failed runs", () => {
    expect(summarizeRuns([run(), run({ state: "fail", passed: false })])).toEqual({
      passed: 1,
      failed: 1,
    });
  });
});

describe("scenarioState", () => {
  const failed = run({ state: "fail", passed: false });
  const errored = run({ state: "error", passed: false, error: "boom" });

  it("passes when any run passed, however the others went", () => {
    expect(scenarioState([errored, run()])).toBe("pass");
    expect(scenarioState([failed, run()])).toBe("pass");
  });

  it("reports ERROR over FAIL when nothing passed and something never ran", () => {
    expect(scenarioState([failed, errored])).toBe("error");
    expect(scenarioState([failed, failed])).toBe("fail");
  });
});

describe("renderReportMarkdown", () => {
  it("renders a stable, grader-readable report", () => {
    expect(renderReportMarkdown(REPORT)).toMatchInlineSnapshot(`
      "# Gauntlet run — visible

      - Started: \`2026-08-11T09:00:00.000Z\`
      - Finished: \`2026-08-11T09:02:00.000Z\` (120s)
      - mock-sms: \`http://localhost:7001\` · jankair: \`http://localhost:7002\`
      - Result: **FAIL** — 1/2 scenario(s) passed

      ## Summary

      | Scenario | Category | Runs passed | Result |
      | --- | --- | --- | --- |
      | S01-happy-path | happy-path | 1/1 | PASS |
      | S05-idempotency | idempotency | 1/2 | FAIL |

      ## Detail

      ### S01-happy-path — PASS

      Category \`happy-path\` · seed \`4201\` · source \`scenarios/visible/S01-happy-path.yaml\`

      #### run 1 — PASS (12s)

      Evidence: \`S01-happy-path/run-1/\`

      | Assertion | Result | Detail |
      | --- | --- | --- |
      | \`bookings.count\` | pass | expected 1 booking(s), found 1 (JNK-A1B2C3/confirmed) |

      ### S05-idempotency — FAIL

      Category \`idempotency\` · seed \`4205\` · source \`scenarios/visible/S05-idempotency.yaml\`

      Multi-run scenario: passes if ANY run passes (1/2 runs passed).

      #### run 1 — FAIL (12s)

      Evidence: \`S05-idempotency/run-1/\`

      > **Timed out** before reaching quiescence.

      Turn failures:
      - turn 1: no reply to the user matching /JNK/ within 240000ms

      | Assertion | Result | Detail |
      | --- | --- | --- |
      | \`bookings.count\` | **fail** | expected 1 booking(s), found 2 (JNK-A1B2C3/confirmed, JNK-D4E5F6/confirmed) |
      | \`sms.atMostOneMatching\` | **fail** | 2 message(s) to the user matched /JNK-[A-Z0-9]{6}/ |

      Failing assertions: \`bookings.count\`, \`sms.atMostOneMatching\`. See \`S05-idempotency/run-1/transcript.md\`, \`S05-idempotency/run-1/bookings.json\`, \`S05-idempotency/run-1/mock-sms-events.json\`.

      #### run 2 — PASS (12s)

      Evidence: \`S05-idempotency/run-2/\`

      | Assertion | Result | Detail |
      | --- | --- | --- |
      | \`bookings.count\` | pass | expected 1 booking(s), found 1 (JNK-A1B2C3/confirmed) |
      "
    `);
  });

  it("renders ERROR distinctly from FAIL and does not show an empty assertion table", () => {
    const errored = renderReportMarkdown({
      ...REPORT,
      passed: false,
      totals: { scenarios: 1, passed: 0, failed: 0, errored: 1 },
      scenarios: [
        {
          ...REPORT.scenarios[0]!,
          state: "error",
          passed: false,
          runs: [
            run({
              state: "error",
              passed: false,
              assertions: [],
              error: "failed to collect ground truth: jankair GET /api/admin/bookings -> 503",
            }),
          ],
        },
      ],
    });

    expect(errored).toContain("| S01-happy-path | happy-path | 0/1 | ERROR |");
    expect(errored).toContain("### S01-happy-path — ERROR");
    expect(errored).toContain("#### run 1 — ERROR (12s)");
    expect(errored).toContain("1 could not be measured (**ERROR**)");
    expect(errored).toContain("**ERROR is not a submission defect.**");
    expect(errored).toContain("> **Harness error — not graded:**");
    expect(errored).toContain("Assertions were not evaluated.");
    // No assertion table at all, rather than a table implying zero checks failed.
    expect(errored).not.toContain("| Assertion | Result | Detail |");
  });

  it("shows the threads of a multi-thread run", () => {
    const threaded = renderReportMarkdown({
      ...REPORT,
      scenarios: [
        {
          ...REPORT.scenarios[0]!,
          runs: [run({ userNumbers: ["+48555010101", "+48555020202"] })],
        },
      ],
    });
    expect(threaded).toContain("Threads: `+48555010101`, `+48555020202`");
  });

  it("escapes pipes so a detail string cannot break the table", () => {
    const withPipe = renderReportMarkdown({
      ...REPORT,
      scenarios: [
        {
          ...REPORT.scenarios[0]!,
          runs: [
            run({
              assertions: [
                {
                  kind: "bookings.noDuplicates",
                  pass: false,
                  detail: "2x WAW-LIS-JA123|2026-08-25|+48555010101",
                  spec: { kind: "bookings.noDuplicates" },
                },
              ],
            }),
          ],
        },
      ],
    });
    expect(withPipe).toContain("2x WAW-LIS-JA123\\|2026-08-25\\|+48555010101");
  });
});
