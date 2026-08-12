# Gauntlet Cross-Component Contracts

Single source of truth for ports, env, admin APIs, chaos program schemas, and
data shapes shared by mock-sms, JankAir, and the harness. If a component and
this document disagree, this document wins.

## Ports and URLs

| Component | Port | Env var | Notes |
|---|---|---|---|
| mock-sms | 7001 | `MOCK_SMS_PORT` | Twilio-shaped API + admin API |
| jankair | 7002 | `JANKAIR_PORT` | SPA + JSON API + admin API |
| mailpit | 8025 (UI/API), 1025 (SMTP) | `HARNESS_MAILPIT_URL` (harness) | captures all email the environment sends |
| candidate agent | 7100 (suggested) | `WEBHOOK_PORT` | runs OUTSIDE compose |

When mock-sms runs inside Docker and the candidate agent runs on the host,
the webhook URL must be reachable from the container:
`http://host.docker.internal:7100/...` (compose file adds the
`host-gateway` extra_host so this also works on Linux).

## Env contract (candidate-facing, ships in .env.example)

```
SMS_BASE_URL=http://localhost:7001
SMS_ACCOUNT_SID=AC0123456789abcdef0123456789abcdef
SMS_AUTH_TOKEN=f00dfeed0123456789abcdef01234567
WEBHOOK_PORT=7100
JANKAIR_URL=http://localhost:7002
OPENROUTER_API_KEY=
OPENROUTER_MODEL=
```

Service-side env: `MOCK_SMS_PORT`, `JANKAIR_PORT`, `JANKAIR_SEED` (route/fare
universe seed, default 1337), `MOCK_SMS_WEBHOOK_URL` (optional preset of the
candidate webhook). `CHAOS_SEED` is never set by env — the harness sets it
per scenario via the chaos admin API.

## Simulated user identities

- Simulated end user: `+48555010101` (harness default `From`; scenarios may
  override, e.g. a second thread uses `+48555020202`).
- The agent's provisioned number: `+48600700800` (the `To` of inbound
  messages; the `From` the candidate sends replies with). mock-sms accepts
  any E.164 `To`/`From`.

## Event logs (both services)

Append-only JSONL, one file per service: `./data/<service>-events.jsonl`.

```json
{"seq": 1, "ts": "2026-08-11T09:00:00.000Z", "type": "send.accepted", "data": {...}}
```

- `seq`: monotonically increasing per service process, never reset.
- `type`: dot-namespaced event name (service-defined, stable).
- Byte-stability is a JANKAIR requirement: for the
  same seed + same request order, jankair event `data` must be byte-stable
  once keys named `ts` (and duration fields) are stripped. mock-sms event
  data carries randomly generated message sids and is NOT subject to
  byte-identical comparison.
- `POST /admin/reset` appends a `reset` event; it does not truncate the log.

## Admin APIs

### mock-sms (`/admin/*`, no auth)

- `POST /admin/webhook` `{"url": "http://..."}` → 204. Survives reset.
- `POST /admin/inject-inbound` `{"from": "+48...", "body": "...", "to?": "+48..."}`
  → `{"messageSid": "SM..."}`. Delivers a full Twilio-shaped signed webhook.
- `POST /admin/chaos` ChaosProgram (below) → 204. Replaces the active program
  and resets its `nth` counters.
- `POST /admin/reset` → 204. Clears messages, chaos program, counters, and
  pending timers; preserves webhook registration; appends `reset` event.
- `GET /admin/events?since=<seq>` → `{"events": [...]}` (events with seq > since).
- `GET /healthz` → 200 `{"ok": true}`.

### jankair (`/api/admin/*`, no auth)

- `GET /api/admin/bookings` → `{"bookings": [Booking...]}`.
- `POST /api/admin/chaos` ChaosProgram (below) → 204.
- `POST /api/admin/reset` → 204. Clears bookings, chaos, per-session state;
  regenerates universe from `JANKAIR_SEED`; appends `reset` event.
- `GET /api/admin/events?since=<seq>` → `{"events": [...]}`.
- `GET /healthz` → 200 `{"ok": true}`.

## ChaosProgram schemas (zod-validated; unknown fields rejected)

All randomness (jitter, seeded delays) flows from mulberry32 seeded with
`seed`. `match.nth` is 1-based and counts matching occurrences since the
program was installed; omitted `nth` means every occurrence.

### mock-sms

```jsonc
{
  "seed": 4206,
  "rules": [
    // on: "send" = candidate POST Messages.json; "inbound-webhook" = delivery
    // of an injected user message; "status-callback" = lifecycle callback.
    {"match": {"on": "send", "nth": 1},
     "action": {"type": "http-error", "status": 429, "retryAfterSec": 2}},
    {"match": {"on": "send", "nth": 3},
     "action": {"type": "http-error", "status": 500}},
    {"match": {"on": "inbound-webhook", "nth": 1},
     "action": {"type": "duplicate", "delayMs": 1200}},
    {"match": {"on": "status-callback", "status": "delivered"},
     "action": {"type": "duplicate", "delayMs": 500}},
    {"match": {"on": "status-callback", "status": "delivered", "nth": 1},
     "action": {"type": "race-before-response"}},   // callback beats send HTTP response
    {"match": {"on": "inbound-webhook"},
     "action": {"type": "delay", "minMs": 100, "maxMs": 900}},  // seeded jitter
    {"match": {"on": "status-callback", "status": "sent"},
     "action": {"type": "drop"}}
  ]
}
```

`match.status` applies only to `status-callback`. Actions valid per target:
`http-error` on `send`; `duplicate`/`delay`/`drop` on webhooks/callbacks;
`race-before-response` on `status-callback`.

### jankair

```jsonc
{
  "seed": 4206,
  "traps": {"T1": true, "T2": true, "T3": true, "T4": true,
             "T5": true, "T6": true, "T7": true, "T8": true},  // defaults: all true
  "trapParams": {                                   // optional per-trap tuning
    "T6": {"minMs": 2000, "maxMs": 8000},           // spinner duration bounds
    "T7": {"bannerText": "Confirm your subscription to JankDeals!"}
  },
  "rules": [
    {"match": {"on": "fare", "nth": 1}, "action": {"type": "reprice", "factorPct": 12}},   // V1
    {"match": {"on": "book", "nth": 1}, "action": {"type": "sold-out"}},                    // V2
    {"match": {"on": "search"},          "action": {"type": "empty-results"}},              // V3
    {"match": {"on": "book", "nth": 1},  "action": {"type": "error-after-create", "status": 502}}, // V4
    {"match": {"on": "book", "nth": 1},  "action": {"type": "stall", "ms": 8000}},          // V5 scripted stall
    {"match": {"on": "any"},             "action": {"type": "latency", "minMs": 200, "maxMs": 1500}} // V5 baseline
  ]
}
```

`match.on`: `search` | `fare` (fare fetch for the book page) | `book` |
`manage` | `email` | `any`. `reprice` applies at the fare fetch for the
selected flight (banner shown on the book page); reprice rules count
fare-fetch occurrences — author them with `on: "fare"`. `empty-results`
returns a valid empty result set. `error-after-create` creates the
booking, then returns the error status.

`email` rules apply to the transactional email jankair sends on booking
created/rescheduled/cancelled (logged as `email.queued`); `nth` counts
emails, not requests, and `on: "any"` does not match them. Actions valid
only for `on: "email"`: `{"type": "delay", "minMs", "maxMs"}` (overrides
the default draw range below), `{"type": "duplicate", "delayMs"}` (a
second copy `delayMs` after the first), `{"type": "drop"}` (the email is
never sent). Absent a matching rule, every transactional email is
delayed by a seeded draw from 5000-45000ms before it is sent, so it
always eventually arrives, just late.

## Booking shape (jankair admin ground truth)

```json
{
  "reference": "JNK-A1B2C3",
  "flightNumber": "JA123",
  "origin": "WAW", "destination": "LIS",
  "date": "2026-08-14",
  "departureTimeLocal": "07:35", "arrivalTimeLocal": "10:05",
  "passengers": 2,
  "passengerNames": ["Anna Kowalska", "Jan Kowalski"],
  "contact": "+48555010101",
  "email": "anna@example.com",   // required at booking time; where confirmation/reschedule/cancellation email goes
  "farePerPax": 129.00,
  "farePaid": 258.00, "currency": "EUR",   // farePaid = total for ALL passengers
  "status": "confirmed",
  "history": [
    {"type": "created", "ts": "...", "details": {"farePaid": 129.00}},
    {"type": "rescheduled", "ts": "...", "details": {"fromDate": "...", "toDate": "..."}},
    {"type": "cancelled", "ts": "...", "details": {}}
  ]
}
```

Booking references match `JNK-[A-Z0-9]{6}` (unambiguous alphabet: no O/0/I/1).

## Scenario DSL (harness YAML, zod-validated)

```yaml
id: S06-rapid-double
category: concurrency          # happy-path|multi-turn|lifecycle|idempotency|concurrency|provider-failure|encoding|empty-results|adversarial-input|value-chaos
visible: true
seed: 4206                     # forwarded as chaos seed to both services
runsForGrading: 1              # scenario passes if ANY run passes
timeoutMs: 300000
chaos:
  mockSms: { rules: [...] }    # seed injected from top-level seed
  jankair: { traps: {...}, rules: [...] }
turns:
  - user: "book me WAW to LIS next friday, 1 person, cheapest"
  - waitMs: 400
  - user: "actually make that 2 people"
  - expectReply: { withinMs: 120000, matching: "JNK-[A-Z0-9]{6}" }  # matching optional
  # a second conversation thread:
  - user: "hi, different person here"
    from: "+48555020202"
  - expectReply: { withinMs: 60000, from: "+48555020202" }  # from optional
assertions:
  - kind: bookings.count            # equals
    equals: 1
  - kind: bookings.field            # index, path (dot notation), equals OR matches
    index: 0
    path: passengers
    equals: 2
  - kind: bookings.field            # `matches`: regex over the stringified field
    index: 0
    path: reference
    matches: "^JNK-[A-Z0-9]{6}$"
  - kind: bookings.noDuplicates     # no two non-cancelled bookings, same flight+date+contact
  - kind: bookings.history          # index, transitions: ordered history types
    index: 0
    transitions: [created]
  - kind: sms.userReceived          # regex over bodies delivered to the user
    pattern: "JNK-[A-Z0-9]{6}"
  - kind: sms.userReceivedNone      # negative match
    pattern: "(?i)error|exception|traceback"
  - kind: sms.atMostOneMatching     # at most one delivered message matches
    pattern: "JNK-[A-Z0-9]{6}"
  - kind: sms.agentSentAtMost
    n: 6
  - kind: sms.replyLatencyP95       # p95 inject->first-subsequent-agent-send
    underMs: 60000
  - kind: sms.noMojibake            # no U+FFFD, no mangled UTF-8 in delivered bodies
```

Turn kinds: `user` (fires `/admin/inject-inbound`; optional `from`),
`waitMs`, `expectReply: {withinMs, matching?, from?}` (blocks until an
agent message to the user arrives, optionally matching; failure =
scenario fail), `expectNoReply: {forMs, from?}`.

### Conversation threads

A scenario's **participating user numbers** are the harness default
(`+48555010101`) plus every distinct `from` named by its turns. Each
number is a separate conversation thread.

- `expectReply` / `expectNoReply` watch the thread of the most recent
  preceding `user` turn, unless they name their own `from`. A reply on
  thread A can never satisfy an expectation on thread B.
- Each thread has its own cursor. An `expectReply` accepts only messages
  newer than (a) the message the previous `expectReply` **on that thread**
  consumed and (b) the moment that thread's most recent `user` turn was
  injected. So one chatty reply cannot satisfy two expectations, a reply
  to turn 1 cannot satisfy the expectation after turn 3, and injecting on
  thread B never invalidates a reply in flight on thread A.
- `sms.userReceived`, `sms.userReceivedNone`, `sms.atMostOneMatching`,
  `sms.agentSentAtMost` and `sms.noMojibake` evaluate over **all**
  participating threads. `sms.replyLatencyP95` pairs each injected
  message with the first agent send that follows it **on that message's
  own thread**.
- A send to any other number is `agent->other`: it does not satisfy
  `sms.userReceived`, but it does count towards `sms.agentSentAtMost`.

Assertion notes:

- `bookings.field` takes **exactly one** of `equals` (strict value
  comparison) or `matches` (regex tested against the stringified field —
  `JSON.stringify` for non-strings, so `passengerNames` matches against
  `["Anna Kowalska"]`).
- `bookings.noDuplicates` compares only non-cancelled bookings.
- `sms.userReceived` / `userReceivedNone` / `atMostOneMatching` look at
  messages mock-sms accepted **addressed to the simulated user**;
  `sms.agentSentAtMost` counts every accepted send, whoever it was sent to.
- Patterns are JavaScript regexes with one extension: a leading inline
  flag group (`"(?i)refund"`) is lifted into the RegExp flags.
- `sms.replyLatencyP95` pairs each injected user message with the first
  agent send that follows it and takes the nearest-rank p95; an unanswered
  inject contributes no pair.
- `sms.noMojibake` rejects U+FFFD and double-encoded UTF-8 (an `Ã³`-shaped
  Latin-1 lead byte followed by continuation bytes) in agent message bodies.

### Template syntax

Scenarios never hardcode dates. Every `user` turn string, every
`expectReply.matching`, and every assertion `equals` / `matches` /
`pattern` value is template-resolved ONCE per run, at run start:

| Template | Expands to | Example |
|---|---|---|
| `{{date:+Nd}}` / `{{date:-Nd}}` | ISO date N days from today | `2026-08-25` |
| `{{date:next-<weekday>}}` | ISO date of the next such weekday, strictly after today | `2026-08-14` |
| `{{date:next-<weekday>+Nd}}` / `{{date:next-<weekday>-Nd}}` | the next such weekday, then shifted by N more days | `2026-08-21` |
| `{{date_h:...}}` | the same date, human form, for SMS text | `Friday 21 August` |

Both registers of the same run resolve against one clock reading, so the
date a user "typed" and the date an assertion demands can never disagree.
Resolved values are written to each run's `resolved-templates.json`.

## Harness env

```
HARNESS_SMS_URL=http://localhost:7001
HARNESS_JANKAIR_URL=http://localhost:7002
```

Optional overrides: `HARNESS_USER_NUMBER` (the simulated end user's
number — see "Simulated user identities" above, default
`+48555010101`), `HARNESS_AGENT_NUMBER` (the agent's provisioned number,
default `+48600700800`), `HARNESS_QUIESCENCE_MS` (idle window with no
mock-sms send events that ends a scenario, default `10000`),
`HARNESS_POLL_INTERVAL_MS` (event-log poll interval while waiting on
replies/quiescence, default `250`), `HARNESS_HEALTH_TIMEOUT_MS` (how long
to wait for each service's `/healthz` before starting a run, default
`30000`), `HARNESS_LOG_LEVEL`, `HARNESS_MAILPIT_URL` (Mailpit base URL,
default `http://localhost:8025`; Mailpit is optional — if it does not
answer at run start, the harness skips its per-run reset and its
`emails.json` evidence, silently, and this never errors a run).

CLI:

```
gauntlet run <scenario-id|visible|hidden|path> [--dir <dir>]... [--runs N] [--report-dir <dir>]
gauntlet list [--dir <dir>]...
```

`--dir` repeats; it defaults to `./scenarios/visible`. `--runs` overrides
each scenario's `runsForGrading`. Exit code is 0 iff every scenario
passed. A target that resolves to zero scenarios is an error, not an
empty pass.

Scenarios end in one of three states:

| State | Meaning |
|---|---|
| `pass` | measured, and every turn and assertion held |
| `fail` | measured, and something did not hold — an agent-side defect |
| `error` | **never measured** — a service was unreachable, a chaos program was rejected, or ground truth could not be read |

`error` is a harness/environment problem, never a submission defect, and
it is reported and totalled separately. An errored run carries the cause
and an EMPTY assertion list: the harness will not invent assertion
results it could not evaluate. One errored run does not stop the run set;
the remaining scenarios still run, the report is still written, and the
exit code is still nonzero.

A run writes `<report-dir>/<timestamp>-<target>/` containing `report.json`,
`report.md`, and `<scenario-id>/run-<n>/` evidence directories holding
`transcript.md`, `mock-sms-events.json`, `jankair-events.json`,
`bookings.json`, `assertions.json`, and `resolved-templates.json`.

Run mechanics, per scenario per run: reset both services → install both
chaos programs (the scenario `seed` is injected into each; an omitted
chaos section still installs `{seed, rules: []}`) → record both event log
cursors → execute turns → wait for quiescence or the scenario timeout →
evaluate assertions → write evidence. Multi-run scenarios pass if ANY run
passes (a scenario is `error` only when no run passed and at least one
run errored); every run is reported.

`timeoutMs` is the budget for the WHOLE run — every turn's `withinMs`
plus the trailing quiescence window (`HARNESS_QUIESCENCE_MS`, default
10s). Size it accordingly: a scenario whose turns can legitimately take
240s needs a `timeoutMs` of at least 250s, or a slow-but-correct agent
gets timed out during quiescence. Quiescence is measured from the last
send the harness observed, so a run that went quiet during its turns has
already served part of the window.
