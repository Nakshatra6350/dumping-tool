# Contributing to Vyron

Thank you for considering it. This page covers how to get set up, what a change needs
before it can be merged, and the one piece of paperwork.

## Before you start

- **Found a security problem?** Do not open a public issue. See [SECURITY.md](SECURITY.md).
- **Planning something large?** Open an issue first and describe it. It is disappointing
  to build something that turns out not to fit.
- **The licence agreement.** Vyron is offered under two licences (see the
  [README](../README.md#security-contributing-licence)), so every contributor is asked to agree to the
  [contributor licence agreement](../docs/CLA.md) once. You keep ownership of your work.

## Set up

You need Node.js 22 or newer, pnpm and Docker.

```bash
pnpm install
```

```bash
cp .env.example .env
```

```bash
pnpm infra:up
```

```bash
pnpm dev
```

When the server first starts it creates the platform owner's workspace and account from
`.env` (`PLATFORM_WORKSPACE`, `PLATFORM_OWNER_EMAIL`, `PLATFORM_OWNER_PASSWORD`). With
the example values, sign in at <http://acme.localhost:5173>. The front page is
<http://localhost:5173>: type any other address there, for example `globex`, to create a
second workspace at <http://globex.localhost:5173>. `pnpm db:reset` starts again from
nothing.

## Where things go

| If you are changing | It belongs in |
|---|---|
| A screen | `frontend/src/features/<feature>` |
| An HTTP route | `backend/src/api/routes`, kept thin: check the permission, validate, call a service |
| What the product does: accounts, workspaces, storage, settings, the activity record | the matching folder in `backend/src` |
| A database table | `backend/src/db`, plus a migration (see below) |
| A type, validation rule or setting used by both server and browser | `shared/src` |
| An enterprise-only feature | `ee/`, under its own licence. The rest must work without it |

Only `backend/src/api` may know about HTTP. Everything else in the backend must be
usable from a command or a background worker too.

[docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md) explains how the parts fit together.

## What a change needs

Run these before opening a pull request. The same checks run automatically on every pull
request.

```bash
pnpm format
```

```bash
pnpm lint
```

```bash
pnpm typecheck
```

```bash
pnpm test
```

```bash
pnpm test:int
```

If you touched how the server starts, how it is built, or how files are served, also run
the test of the production build:

```bash
pnpm build
```

```bash
pnpm test:smoke
```

Beyond passing checks:

- **Tests for behaviour, not for lines.** A change to what the product does comes with a
  test that would have failed before it. Integration tests use the real local services
  and their own throwaway database, so they never touch your development data.
- **Anything that crosses workspaces needs an isolation test.** If a route takes an ID,
  there should be a test that calls it as another workspace and is refused.
- **Every change a person makes is recorded.** If you add an action that changes
  something, write it to the activity record. Never put a secret in it.
- **No text in code.** Everything a person reads goes in `frontend/src/locales`, in
  English and Hindi. The compiler rejects a language file with a missing key.
- **Times are stored in UTC** and shown in the reader's timezone.
- **Colours come from the existing tokens.** See [docs/BRAND.md](../docs/BRAND.md). Please do
  not introduce new colours.
- **Check it on a phone-width screen**, in both themes and both languages.
- **Permissions are enforced by the API.** Hiding a button is a courtesy to the person
  using the app, not the protection.

## Commits and pull requests

- Keep a pull request to one subject. Smaller is easier to review and safer to merge.
- Write the commit message as what the change does and why, in plain words.
- Say how you tested it, and include a screenshot for anything visible.

## Database changes

Edit the table definitions in `backend/src/db`, then write the migration, giving it a
name that says what it does:

```bash
pnpm db:generate add_backups
```

This writes a file under `backend/migrations`. Read the SQL, then commit it with your
change. There are two sets: `platform` for the main database and `tenant`, which is
applied to every workspace database. The server applies new migrations by itself when it
starts.

Never edit a migration that has already been merged: add a new one. The server checks,
and refuses to start if an applied migration has been changed.
[docs/DATABASE.md](../docs/DATABASE.md#5-migrations) has the details.
