# TTC Engineering Assessment — SMS Flight Assistant

**What you're building.** An AI agent reachable over SMS that books flights
on JankAir (a demo airline site we host locally). A user texts what they
want; your agent converses, books through the website using Browser Use
running locally, and confirms with a booking reference. Reschedule and
cancel are in scope.

**Environment.** `docker compose up` gives you: a Twilio-shaped SMS
provider (docs in `docs/mock-sms-api.md` — integrate as you would with
real Twilio, including webhook signatures) and the JankAir site. The
scenario runner ships in this repo, with 10 test scenarios you can
execute at will (`pnpm gauntlet run visible`, after `pnpm install &&
pnpm -r build`). We'll give you an OpenRouter API key for all your LLM
calls — it has a credit cap; if you need more, just ask.

## Rules

- Book through the JankAir **WEBSITE** with Browser Use. The site's
  internal JSON API is off-limits for booking and searching — part of what
  we're assessing is browser-agent engineering. (Using the documented
  manage/lookup flow via the website is fine and encouraged.)
- Use any language, framework, and AI development tooling you like. We
  expect and encourage heavy AI-assisted development — we'll read your
  commit history with interest.
- Ask us anything, anytime, at the contact below. We respond within 2h,
  10:00-18:00 CET. Asking good questions is not a weakness here.

## How you'll be graded

Your submission will be run against the 10 scenarios you have AND a larger
hidden set. Every hidden scenario is a harder version of something the
visible set already demonstrates — same categories, higher difficulty. The
categories, plainly: correctness of the core flows; idempotency and
duplicate handling; concurrency; failure handling and recovery (both the SMS
provider and JankAir can misbehave — the visible set shows you how); text
encoding; graceful handling of empty or adversarial input; what the end user
experiences when things go wrong; observability (you will be asked to
diagnose a failure using your own logs and traces in a live session); code
quality; the quality of your questions and documented assumptions; and how
you used your AI tools (commit history plus a short conversation about your
workflow).

## How to work and submit

1. Create a **private copy** of the repository you received and invite
   [@scottfrasso](https://github.com/scottfrasso) as a collaborator. Use
   the same repo URL you were sent — for most candidates that's
   `https://github.com/scottfrasso/ttc-gauntlet`, shown as the example
   below.
   (GitHub doesn't allow a private fork of a public repo — clone it and
   push to a new private repository instead:)

   ```bash
   git clone https://github.com/scottfrasso/ttc-gauntlet.git && cd ttc-gauntlet
   git remote rename origin upstream
   gh repo create <your-username>/ttc-gauntlet --private --source=. --remote=origin --push
   gh api -X PUT repos/<your-username>/ttc-gauntlet/collaborators/scottfrasso
   ```

   (Or the same via the GitHub UI: create a private repo, push, then
   Settings → Collaborators → add `scottfrasso`.)
2. Build your agent **inside your copy**, in its own top-level directory
   (e.g. `agent/`), with full commit history — no squashing; how you work
   is part of what we read.
3. **Don't change the environment services** — `packages/mock-sms`,
   `packages/jankair` (and `packages/shared`, which they build on), and
   the root compose file stay as shipped. The graded run pairs your agent
   with our own pristine copy of them, so changes there won't — and
   mustn't — affect the result. Everything else is yours to extend:
   add your own scenarios, build evals on top of the harness, make a demo
   UI if you like. What we grade with is the standardized interface in
   step 4.
4. `make run` from the repo root starts your agent — and only your agent;
   the environment services come from `docker compose up` separately. It
   must honor the env contract in `docs/submission-contract.md`, answer
   `GET /healthz` with 200, and register its webhook with mock-sms
   automatically on startup. This is the interface the graded run uses —
   our own harness and scenario set will be pointed at your agent exactly
   this way.
5. Your agent's README covers: how to run, architecture (10 lines max),
   assumptions made and why, known limitations, and "what I'd do with
   another week."

## Timeline

This is not a timed exercise. Approach it like you would any problem at a
real job.

## Contact

> Filled in per candidate at delivery: name + channel + hours
> (10:00-18:00 CET, 2h SLA).

---

Good luck. Build it like it's going to production, scoped like it's a
prototype. Everything below is the "how to run it" companion.

## What's here

- **mock-sms** — a Twilio-shaped SMS provider. Integrate with it exactly as
  you would with real Twilio (Basic auth, webhook signatures, retries).
- **JankAir** — a fake airline search/booking site you drive with Browser
  Use, not its internal JSON API.
- **A scenario runner** (`gauntlet`) with 10 visible test scenarios you can
  run against your own agent at will.
- **A reference agent** used only to smoke-test this environment during its
  own build — it is not shipped to you, and it is not a model answer.

Everything runs locally. There is no real Twilio, no cloud Browser Use, and
nothing of any client's is reachable from here.

## Quickstart

1. **Start the environment:**

   ```bash
   docker compose up --build
   ```

   This starts mock-sms on `:7001` and JankAir on `:7002`.

2. **Smoke-check both services:**

   ```bash
   curl http://localhost:7001/healthz   # {"ok":true}
   curl http://localhost:7002/healthz   # {"ok":true}
   ```

3. **Copy the env file and fill in your OpenRouter key:**

   ```bash
   cp .env.example .env
   # edit .env: set OPENROUTER_API_KEY and OPENROUTER_MODEL
   ```

   The `.env` file is a local convenience only. The graded run supplies
   configuration via environment variables directly (see
   `docs/submission-contract.md`) — make sure your agent reads env vars,
   not the `.env` file, at least in its `make run` path.

4. **Build and run your agent** so it's listening on `WEBHOOK_PORT`
   (default `7100`) and registers itself with mock-sms via
   `POST /admin/webhook` (docs/mock-sms-api.md). If your agent runs inside
   Docker, remember mock-sms needs `http://host.docker.internal:<port>/...`
   to reach it on the host — see `docs/contracts.md`.

5. **Run the visible scenario set against your agent:**

   ```bash
   pnpm install
   pnpm -r build
   node packages/harness/dist/cli.js run visible
   ```

   (or, from the repo root, `pnpm gauntlet run visible` — see
   `package.json`.) Reports land under `report/<timestamp>-visible/`:
   `report.json`, `report.md`, and a `<scenario-id>/run-1/` evidence
   directory per scenario with a full transcript and event logs.

## Repo layout

| Path | What it is |
|---|---|
| `docker-compose.yml` | Starts mock-sms, JankAir, and Mailpit |
| `packages/mock-sms/` | Twilio-shaped SMS provider |
| `packages/jankair/` | Fake airline site (React SPA + JSON API) |
| `packages/harness/` | Scenario runner / user simulator / scorer (`gauntlet` CLI) |
| `packages/shared/` | Small utilities shared across services (event log, PRNG) |
| `scenarios/visible/` | The 10 scenarios you can run (`S01`-`S10`) |
| `docs/` | This environment's documentation (see below) |
| `.env.example` | The full env contract, ready to copy to `.env` |

## Docs

- `docs/mock-sms-api.md` — full mock-sms API reference: auth, all three
  Messages endpoints, segment math, status lifecycle, webhook signatures
  (with a worked example and validation snippets), retry behavior, error
  shapes.
- `docs/submission-contract.md` — the hard requirements your submission
  must meet, plus the env contract and how the hidden grading run will
  execute it.
- `docs/rubric.md` — the published grading weights.
- `docs/contracts.md` — the single source of truth for ports, env,
  admin APIs, chaos program schemas, event log and booking shapes, and the
  scenario DSL. If any other doc disagrees with it, this one wins.

## A note on source access

You can read all of this environment's source code — mock-sms, JankAir,
and the harness are not black boxes, and there's no expectation that you
avoid looking. Understanding how the chaos engine works, or what the
harness actually asserts, is fair game and won't be held against you.
What's off-limits is stated explicitly in the Rules above (the JankAir
website vs. its internal JSON API) — everything else is open.

## Browser Use

Your agent drives JankAir with [Browser
Use](https://github.com/browser-use/browser-use) running locally on your
own machine, under your own control — there is no shared or cloud Browser
Use account involved in this environment.
