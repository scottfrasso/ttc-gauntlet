# Submission Contract

These are hard requirements. The hidden grading run depends on every one of
them — treat this as a contract, not a suggestion.

## Checklist

- [ ] Your submission is a **private copy** of this repo (clone + push to
      a new private repository — GitHub can't make a private fork of a
      public repo) with your agent added in its own top-level directory
      (e.g. `agent/`), and [@scottfrasso](https://github.com/scottfrasso)
      invited as a collaborator.
- [ ] **The environment services are unmodified**: `packages/mock-sms`,
      `packages/jankair`, `packages/shared`, and the root compose file
      stay as shipped. Extending the harness, adding your own scenarios or
      evals, or building demo tooling is fine and welcome — grading always
      runs OUR pristine environment and harness against your agent, so
      only the startup interface below matters.
- [ ] Full commit history (no squash; history is graded).
- [ ] `make run` from the repo root starts your agent — and ONLY your
      agent; the environment services come from `docker compose up`
      separately. Healthcheck: `GET /healthz` returns 200.
- [ ] On startup, your agent registers its webhook with mock-sms
      automatically (`POST /admin/webhook` per `docs/mock-sms-api.md`, or
      by honoring a preset `MOCK_SMS_WEBHOOK_URL` on the provider) — no
      manual step. The grading run treats "up but never registered" the
      same as "didn't start".
- [ ] Config via env only: `SMS_BASE_URL`, `SMS_ACCOUNT_SID`,
      `SMS_AUTH_TOKEN`, `WEBHOOK_PORT`, `JANKAIR_URL`, `OPENROUTER_API_KEY`,
      `OPENROUTER_MODEL`.
- [ ] Structured logs to stdout (JSON lines) AND a `logs/` or trace artifact
      you can navigate. The debug challenge is performed against your own
      telemetry — not ours.
- [ ] README covering: how to run, architecture (10 lines max), assumptions
      made and why, known limitations, "what I'd do with another week."
- [ ] `EVALS.md` or equivalent if you wrote your own agent evals.

## Env contract

| Variable | Example / default | Notes |
|---|---|---|
| `SMS_BASE_URL` | `http://localhost:7001` | mock-sms base URL |
| `SMS_ACCOUNT_SID` | `AC0123456789abcdef0123456789abcdef` | fake Twilio AccountSid |
| `SMS_AUTH_TOKEN` | `f00dfeed0123456789abcdef01234567` | fake Twilio AuthToken |
| `WEBHOOK_PORT` | `7100` | your agent's inbound webhook port |
| `JANKAIR_URL` | `http://localhost:7002` | JankAir base URL |
| `OPENROUTER_API_KEY` | (provided to you) | all LLM calls go through OpenRouter |
| `OPENROUTER_MODEL` | (your choice) | any OpenRouter model |

Your agent must read all of the above from the environment, with no other
required configuration. If your agent runs inside `docker compose` alongside
mock-sms/JankAir, remember that a URL like `http://localhost:7001` from
inside a container needs to become `http://host.docker.internal:7001` (or
the equivalent) to actually reach services in a sibling container or on the
host — how you wire that is your call, but it must work with only the env
vars above.

## How the hidden run will execute your submission

We clone your private copy, start OUR environment (`docker compose up`
from our pristine checkout), and confirm mock-sms and JankAir are healthy.
We then start your agent with `make run` from your repo root, using only
the env vars in the table above, and confirm `GET /healthz` on your agent
returns 200. Once your agent is up and has registered its webhook
with mock-sms, we run `gauntlet run` against a larger scenario set than the
10 you have (see `docs/rubric.md` — "hidden set robustness"). A submission
that doesn't start per this contract after one assisted attempt is a hard
gate: it fails regardless of what else the environment shows.
