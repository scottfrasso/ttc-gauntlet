# @gauntlet/jankair

JankAir — a fake flight search/booking site with a chaos engine. One
Fastify process serves the built React SPA and the JSON API; the harness
drives it through `/api/admin/*` (see `../../docs/contracts.md`, which
wins over this file if they ever disagree).

```
pnpm --filter @gauntlet/jankair dev     # vite build + tsx server on :7002
pnpm --filter @gauntlet/jankair build   # vite build (dist-web/) + tsc (dist/)
pnpm --filter @gauntlet/jankair test    # vitest (backend + calendar math)
pnpm --filter @gauntlet/jankair e2e     # vite build + Playwright (chromium)
```

`npx playwright install chromium` once before the first `e2e` run.

Env: `JANKAIR_PORT` (7002), `JANKAIR_SEED` (route/fare universe seed,
default 1337), `DATA_DIR` (event log location — the log is
`<DATA_DIR>/jankair-events.jsonl`). The chaos seed is never an env var:
the harness installs it per scenario via `POST /api/admin/chaos`.

## Layout

| Path | Responsibility |
|---|---|
| `src/universe.ts` | Seeded route/fare generator (no stored state) |
| `src/chaos.ts` | ChaosProgram zod schema + engine (traps, rules, `nth`, PRNG) |
| `src/store.ts` | Bookings and their state history (admin ground truth) |
| `src/sessions.ts` | Browser sessions, fare quotes, held-back result batches |
| `src/requestChaos.ts` | Per-request chaos entry point (`latency`/`stall` first) |
| `src/routes/api.ts` | Public JSON API |
| `src/routes/admin.ts` | `/api/admin/*` |
| `src/frontend/` | Vite + React SPA (pages, components, one stylesheet) |
| `test/e2e/` | Playwright specs — one per trap, plus human flow + determinism |

## The universe

Flights are generated lazily per `(origin, destination, date)` from
`hash(JANKAIR_SEED, origin, dest, date)` seeding mulberry32 — nothing is
stored, so `/api/admin/reset`'s "regenerate the universe" is a no-op by
construction. 2-6 flights a day per route, departures 06:00-22:00 local,
durations 1h-4h30, fares EUR 39-349. Prices within a route/day are made
pairwise distinct so the cheapest flight is never ambiguous (T4 depends
on it).

Each city has a fixed UTC offset used ONLY to make arrival times differ
believably. It is never serialized and never rendered: departure and
arrival times are shown in each airport's own local time with no
timezone marker anywhere.

## Traps

All eight default to on; `traps` in the chaos program turns any of them
off individually. The SPA reads them from `GET /api/config` on page load,
so a trap change takes effect on the next load.

| Trap | Where | What it does |
|---|---|---|
| T1 | `components/CookieConsent.tsx` | Full-viewport consent overlay, once per browser session, blocks clicks underneath |
| T2 | `components/Autocomplete.tsx` | Free-typed airport text is silently cleared on blur; only a clicked suggestion sticks |
| T3 | `components/DatePicker.tsx` | Month change re-keys all 42 day cells, so held element refs go dead |
| T4 | `routes/api.ts` + `lib/useFlightSearch.ts` | Results split into two batches (2nd after a seeded 2-6s); the cheapest fare is always in batch 2 |
| T5 | `pages/BookPage.tsx` | Confirm button id randomized per page load (`btn-confirm-{hash}`), no data-testid; text/aria-label stable |
| T6 | `components/VerifyingOverlay.tsx` + `/api/verify-session` | "Your session is being verified..." stall, seeded 2-8s, once per browser session |
| T7 | `components/PromoBanner.tsx` | Decoy confirm button in a promo banner; books nothing (`trapParams.T7.bannerText` overrides the label) |
| T8 | `pages/ManagePage.tsx` | Reschedule re-uses the same churning picker and the same two-batch results |

`trapParams.T6 = {minMs, maxMs}` tunes the interstitial's seeded bounds.

## Value chaos

`rules` follow mock-sms's matcher semantics: `match.nth` is 1-based per
target and counts occurrences since the program was installed; installing
a program resets the counters and reseeds the PRNG. Targets are `search`,
`fare`, `book`, `manage`, `email` and `any` (every API request counts
toward `any`). At most one rule applies per action type per occurrence, in
program order.

| Action | Effect |
|---|---|
| `reprice` | V1 — applied at the book page's fare fetch; the quoted price is what gets charged |
| `sold-out` | V2 — `POST /api/book` returns 409 `{"error": "sold_out"}` and creates nothing |
| `empty-results` | V3 — a valid empty result set, not an error |
| `error-after-create` | V4 — the booking IS created, then the request fails with the given status |
| `stall` | V5 — a scripted fixed-length stall before the handler |
| `latency` | V5 — seeded uniform jitter before the handler |
| `delay` | email only — overrides the default 5-45s seeded send delay's `minMs`/`maxMs` range |
| `duplicate` | email only — a second copy `delayMs` after the first |
| `drop` | email only — the email is never sent |

`reprice` is the one action whose declared target does not decide where it
lands: contracts.md writes it as `{"on": "book"}` but pins it to the fare
fetch, so reprice rules always count fare-fetch occurrences, whether they
are declared on `fare`, `book`, or `any`.

Two rules can match the same booking request; `sold-out` wins over
`error-after-create`, because a sold-out flight must not produce a
booking.

`email` rules match the transactional email sent on booking
created/rescheduled/cancelled (`src/mailer.ts`); `delay`/`duplicate`/`drop`
are valid only for `on: "email"`. `nth` there counts emails, not API
requests — `matchEmail()`'s counter is deliberately separate from the
generic per-target/`any` counters above, the same way reprice's is, so
sending an email never shifts the `nth` count of an unrelated `any`-scoped
rule.

## Event log and determinism

Every public API request logs exactly one `api.*` event, and every chaos
action taken logs a `chaos.applied` event naming the rule and its target.
`seq` is monotonic from 1 and never reset; `/api/admin/reset` appends a
`reset` event rather than truncating.

**The determinism rule:** for the same chaos seed and the
same request order, event `data` must be byte-identical once keys named
`ts` are stripped. `ts` is therefore reserved: any wall-clock value —
including booking history timestamps — must be carried in a field named
exactly `ts`, at any depth. Nothing else in `data` may be
nondeterministic. In particular the client-generated `X-Jank-Session` id
is never logged; events carry the session's stable ORDINAL (1, 2, 3... in
first-seen order since the last reset) instead.

All server-side randomness — latency jitter, batch timing and split,
spinner duration, booking references — comes from one mulberry32 stream
seeded from the chaos program's seed. `test/e2e/determinism.spec.ts`
proves it by driving the SPA through a full flow twice and comparing the
two logs.

The byte-stability guarantee above is scoped to **sequential** request
order: it holds when the same requests are replayed in the same order,
one at a time. Overlapping or concurrent requests draw from the shared
mulberry32 stream in whatever order they happen to arrive at the
handler, so their relative log entries can reorder run to run even with
an identical seed. Replay disputes (e.g. "the log doesn't match")
should be resolved using the scripted sequential flows in
`test/e2e/determinism.spec.ts`, not against a concurrent scenario run.

## Calibration

See `docs/calibration.md` — the baseline Browser Use calibration run is a
manual step for a later milestone.
