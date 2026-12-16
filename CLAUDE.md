# Vyron: notes for Claude (read this first)

This file carries the project's working rules and its current state from one
computer and one Claude session to the next. Claude Code reads it automatically at
the start of every session in this folder. **Update the "Where we are" section at
the end of each working session**, and commit it with the work.

Last updated: 16 December 2026.

## What this is

**Vyron**, *"Recovery without boundaries."*: a multi-tenant database backup and
restore platform. It was called DBRB until 14 December 2026; any old note that says
DBRB means this product. The name is settled: do not reopen it.

- `docs/PRODUCT_PLAN.md`: roadmap, the decision log (decisions 1 to 25) and milestone
  status. Read it rather than trusting memory.
- `docs/ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/CONFIGURATION.md`,
  `docs/DEPLOYMENT.md`: what is built and how it works.
- `docs/BRAND.md`: name, acorn logo, colours, voice.
- `README.md` opens with a "Where things are" map. Keep it accurate.

## How the owner wants the work done

- **Never commit or push without asking first and getting a clear yes.** Make and
  test the change, report, then ask. This applies every time.
- **Ask when in doubt, before planning.** Put a real fork in the road to them as a
  short question with a recommended option. Implementation details with a
  conventional answer: decide, and mention it.
- **Milestones with a check-in after each.** Stop and report at the end of a
  milestone instead of rolling into the next.
- **Product behaviour is set in the admin panel, never in environment variables.**
  `.env` holds only what the server needs to boot. Secrets typed in the panel are
  stored encrypted.
- **Local first.** Build and test on the local Docker stack. AWS (Mumbai), the
  domain and deployment come later.
- **Quality bar:** "a WOW level". Compliance matters: nothing that could lead to a
  ban or a fine.
- Plain, friendly language in replies. They read English and Hindi; the app ships
  both, and every user-facing string goes in `frontend/src/locales/en.ts` and `hi.ts`.

## Rules for the code

- **Layout is three packages:** `frontend/` (React + Vite), `backend/` (one package:
  `src/api` is HTTP, the other `src/*` folders are services, `migrations/` holds SQL,
  `src/cli` the commands) and `shared/`. Do not reintroduce `apps/` and `packages/`
  or split the backend.
- **Data placement (owner's words: "keep everything in tenants db which is related to
  them, our main db should only contain info about tenant and connections"):**
  - `vyron_platform` holds only the list of workspaces, how to reach each
    (`tenant_connections`) and the platform's own tables. No accounts, no sessions.
  - Each workspace has its own database, **named after its address**
    (`vyron_t_acme`, never a random id), holding everything it owns, people
    included. New workspace-owned tables go in `backend/src/db/tenant/schema.ts`.
  - A workspace is found by its subdomain (`acme.localhost:5173` locally,
    `acme.vyrondb.dev` later), sent on every API call in the `X-Tenant` header.
  - Do not propose a central user table or sign-in across workspaces without asking.
- **The platform owner** is created by the server at start-up from
  `PLATFORM_WORKSPACE`, `PLATFORM_OWNER_EMAIL` and `PLATFORM_OWNER_PASSWORD` in
  `.env`, once per database. Signing up never grants it. Never print the password.
- **Theme is fixed:** forest green `#1f4d3a`, beige `#f5efe3`, purple `#6444b8`
  (full list in `docs/BRAND.md`; tokens at the top of
  `frontend/src/styles/app.css`). Green and beige set the scene; purple means "act
  here" or "you chose this", used generously, not only for tiny details. Tree rings
  only on the front and sign-in pages. A status always has an icon and a word. Do
  not propose other palettes: the owner dislikes colours changing "again and again".
- **`legacy/`** is the original single-user tool. Keep it until the new platform does
  everything it does (PostgreSQL and MySQL dumps; schedules: on demand, one time,
  daily, weekly, cron; email on completion; downloads; retention; S3 or local
  storage). Then remove it and every reference to it (CI job, README, lint and
  format ignores, `.gitignore` lines) without being asked again, and say so.
- Plan for more engines later: MongoDB, SQL Server, SQLite, Redis, Cassandra,
  ClickHouse.
- This repository is public. Never commit `.env`, keys, or personal details. The
  company repository this project was first copied from must never be pushed or
  changed.

## Setting up on a new computer

You need Node.js (version in `package.json`), pnpm, Docker Desktop and Git.

```
pnpm install
cp .env.example .env          # then set PLATFORM_OWNER_PASSWORD to your own
pnpm infra:up                 # MySQL 3310, Valkey 6380, S3 9000/9001, Mailpit 8025
pnpm dev                      # API on :4000, web app on :5173
```

Open http://localhost:5173, or sign in at http://acme.localhost:5173 with the owner
from `.env`. Emails land in Mailpit at http://localhost:8025.

Checks: `pnpm format:check`, `pnpm lint`, then per package `pnpm exec tsc --noEmit`
and `pnpm exec vitest run`; integration tests with
`pnpm exec vitest run --config vitest.int.config.ts` in `backend/` (needs the Docker
stack); `pnpm build` then `pnpm test:smoke`.

`.env` is not in Git. On a new computer, `MASTER_KEY` and `SIGNING_KEY` can be new
values for local work: the old local data was not carried over.

**Windows notes from the first computer:** run heavy commands one package at a
time if the disk is nearly full; stopping a background `pnpm dev` may leave its
node processes running on 4000 and 5173; in Git Bash set `MSYS_NO_PATHCONV=1`
before `docker exec` with paths; `gh` was not installed, and CI results can be read
from `https://api.github.com/repos/Nakshatra6350/dumping-tool/actions/runs`.

## Where we are (16 December 2026)

Everything is committed and pushed to `main`
(commit `9215dac`, "Rename DBRB to Vyron, and give each workspace its own database").

**Done**
- **Milestone 1, foundation and storage:** built and tested locally. Workspaces each
  with their own database and address, sign-up and sign-in, roles, layered settings,
  storage (local disk, platform S3, workspace's own S3) set in the admin panel,
  tamper-evident activity record, English and Hindi, light and dark themes, CI.
- **Rebrand to Vyron** (12 to 14 Dec): name, acorn logo, forest green, beige and
  purple theme, all code identifiers (`@vyron/*`, `vyron_platform`, `vyron_t_`,
  `vyron_session`, Docker project `vyron-dev`), docs, emails.
- Last full run (14 Dec): 67 unit, 114 integration and 10 production smoke checks
  passed. On GitHub, the CI workflow passed.

**Open, in the order I would take them**
1. **Security check failing on GitHub** (`pnpm audit --prod --audit-level high`):
   `zod` below 4.6.6 (GHSA-mrhx-c7xc-m3w5) and `body-parser` below 2.4.0, via
   express (GHSA-27r3-jxmh-p828), plus 6 moderate warnings. Not a risk while it only
   runs locally, but must be fixed before launch. I proposed: update, rerun all
   tests, commit and push. **The owner had not answered yet.** Dependabot also
   opened update branches.
2. **Milestone 2, backup engines:** engine plug-in system, PostgreSQL and MySQL
   backup and restore, job queue and workers, scheduler, downloads through signed
   links, then retire `legacy/`. Not started. Ask the owner before planning it.
3. **Before launch:** trademark search for the name and logo (India, US, EU), buy a
   domain (`vyrondb.dev` is only an example and is not bought), reserve handles.
   The sign-in page shows a sample terminal saying "restore verified": that feature
   does not exist yet, so make it true or remove it.
4. **Unanswered product question:** the owner asked why anyone would pay when AWS
   and Azure include backups. My answer: cloud backups stay inside one provider,
   RDS automatic retention stops at 35 days, Azure MySQL backups cannot be exported.
   Suggested first customers are agencies and IT providers that look after many
   clients' databases, and suggested talking to 5 to 10 of them first. Competitors
   noted: Databasus (free, open source), SimpleBackups (paid).
5. The Hindi tagline *"रिकवरी, बिना किसी सीमा के।"* was never confirmed by the owner.
