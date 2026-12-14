<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/logo-lockup-dark.svg" />
    <img src="docs/brand/logo-lockup.svg" alt="Vyron" width="300" />
  </picture>
</p>

<p align="center"><strong>Recovery without boundaries.</strong></p>

Vyron is a database backup and restore platform that several organisations can share safely.
Each organisation (a *workspace*) gets its own address and its own private database, which
holds everything that belongs to it, its people included. It chooses where its backups are
stored, and has a tamper-evident record of everything that happens in it.

> **Status: milestone 1 of 3 (foundation and storage).** Accounts, workspaces, storage and
> the activity record work today. Taking and restoring backups arrives in milestone 2.
> The original single-user tool still runs from [`legacy/`](legacy/) until then.

## Where things are

```
frontend/                 THE WEBSITE: everything you see in the browser (React)
  src/
    features/             one folder per screen: auth, overview, storage, activity, ...
    components/           buttons, fields, cards, icons, logo
    locales/              every piece of text, in English (en.ts) and Hindi (hi.ts)
    styles/               colours and layout

backend/                  THE SERVER: everything that runs behind the website
  src/
    api/                  THE APIs: the addresses the website calls
      routes/               site.ts, auth.ts, workspace.ts, platform.ts
      middleware.ts         which workspace, sessions, permissions, rate limits, errors
      server.ts             starts the server
    auth/                 accounts, sign-in, sessions (kept in each workspace's database)
    tenancy/              workspaces: creating each one's own database, and working out
                          which workspace a request is for
    storage/              where backups go: local disk or S3
    settings/             settings and who may change them
    audit/                the activity record
    crypto/               encryption and password hashing
    db/                   table definitions and the migration runner
    cli/                  commands: db:migrate, db:status, db:reset, ...
  migrations/             DATABASE MIGRATIONS (SQL files)
    platform/               for the main database
    tenant/                 for every workspace's database

shared/                   Types and validation rules used by BOTH frontend and backend,
                          including what a workspace address may look like

infra/                    Docker services for your machine (MySQL, Redis, S3, mail)
docs/                     Guides: database, architecture, configuration, deployment, plan
legacy/                   The original single-user tool (removed once milestone 2 replaces it)
ee/                       Reserved for paid enterprise features (empty)
```

| I want to... | Look in |
|---|---|
| Change a screen | `frontend/src/features/<screen>/` |
| Change wording or a translation | `frontend/src/locales/en.ts` and `hi.ts` |
| Add or change an API | `backend/src/api/routes/` |
| Change what an API does | the matching folder in `backend/src/` (`auth`, `storage`, ...) |
| Change a database table | `backend/src/db/`, then `pnpm db:generate <name>` |
| See what the database looks like | [docs/DATABASE.md](docs/DATABASE.md) |
| Change the rules for workspace addresses | `shared/src/workspace.ts` |

## Run it on your machine

You need [Node.js 22 or newer](https://nodejs.org), [pnpm](https://pnpm.io/installation) and
[Docker Desktop](https://www.docker.com/products/docker-desktop/).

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

The first time it starts, the server creates **your workspace and your account** by
itself, from three lines in `.env`: `PLATFORM_WORKSPACE`, `PLATFORM_OWNER_EMAIL` and
`PLATFORM_OWNER_PASSWORD`. With the example values that is the workspace `acme`.

Open <http://acme.localhost:5173> and sign in with that email and password. This account
is the **platform owner**, who also sees the *Platform* section of the menu. It is created
once: restarting or redeploying finds it there and does nothing.

<http://localhost:5173> is the front page, where anyone else types the address they would
like, for example `globex`, and creates a workspace of their own at
<http://globex.localhost:5173>.

Workspace addresses work in Chrome, Edge and Firefox with nothing to set up, because
browsers send every `*.localhost` name to your own machine.

`pnpm infra:up` starts four local services in Docker. They stand in for the cloud services
used later, so nothing needs an AWS account yet:

| Service | Address | Stands in for |
|---|---|---|
| MySQL 8.4 | `127.0.0.1:3310` | Amazon RDS |
| Valkey (Redis-compatible) | `127.0.0.1:6380` | Amazon ElastiCache |
| RustFS (S3-compatible) | `http://127.0.0.1:9000`, console on `:9001` | Amazon S3 |
| Mailpit (catches all email) | <http://localhost:8025> | Amazon SES |

To look inside the database with DBeaver or a similar tool, see
[docs/DATABASE.md](docs/DATABASE.md#connecting-with-dbeaver).

## Commands

| Command | What it does |
|---|---|
| `pnpm dev` | Runs the backend (port 4000) and the frontend (port 5173), restarting on changes |
| `pnpm infra:up` / `pnpm infra:down` | Starts / stops the local Docker services |
| `pnpm db:status` | Shows which migrations every database has had |
| `pnpm db:migrate` | Applies migrations that have not run yet. The server also does this at start-up |
| `pnpm db:generate <name>` | Writes a new migration file after you change a table definition |
| `pnpm db:reset` | Wipes local data and starts again, creating the platform owner from `.env` once more. Refuses to run in production |
| `pnpm test` | Unit tests. No services needed |
| `pnpm test:int` | Integration tests against the local Docker services |
| `pnpm build` then `pnpm test:smoke` | Builds for production and checks that the built server really starts and works |
| `pnpm typecheck` / `pnpm lint` / `pnpm format` | Type checking, linting, formatting |
| `pnpm build` then `pnpm start` | Runs the production build |

## What works today

- **An address and a database of your own.** Creating a workspace gives it its own
  address (`acme.your-domain`), and its own MySQL database named after it
  (`vyron_t_acme`) with its own MySQL user. One workspace's credentials cannot read
  another's data; MySQL itself refuses.
- **Nothing of yours in a shared table.** Accounts, sessions, settings, storage details
  and the activity record all live in the workspace's own database. The shared database
  only lists which workspaces exist and how to reach them.
- **Storage you choose, from the admin panel.** Backups can go to the server's disk, to an
  S3 bucket run by the platform, or to an S3 bucket the workspace owns. The platform owner
  sets the rules; each workspace chooses within them. Bucket details are typed into the
  panel, tested, and stored encrypted.
- **Migrations that run themselves.** At start-up, any migration a database has not had
  yet is applied to it and recorded, for the main database and for every workspace.
- **A record you can prove.** Every change is written to an append-only log in which each
  entry is chained to the one before it. Editing or deleting an entry is detectable.
- **Roles.** Owner, admin, operator, auditor and viewer, enforced on the server.
- **Two languages, every timezone.** English and Hindi. Times are stored in UTC and shown
  in each person's own timezone.
- **Dark and light themes**, usable on a phone.

## Guides

- [docs/DATABASE.md](docs/DATABASE.md): how the databases are laid out, every table, how migrations work, how to connect.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the pieces fit together and why.
- [docs/CONFIGURATION.md](docs/CONFIGURATION.md): every setting and where it lives.
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): building and running in production.
- [docs/PRODUCT_PLAN.md](docs/PRODUCT_PLAN.md): the roadmap.
- [docs/BRAND.md](docs/BRAND.md): the name, logo and colours.

## Security, contributing, licence

- Please report vulnerabilities privately. See [SECURITY.md](.github/SECURITY.md).
- Contributions are welcome: see [CONTRIBUTING.md](.github/CONTRIBUTING.md). They need a signed
  [contributor licence agreement](docs/CLA.md), because Vyron is offered under two licences.
- Vyron is open-core. Everything outside `ee/` is licensed under the **GNU Affero General
  Public License v3.0 only** ([LICENSE](LICENSE)): you may use, self-host and modify it, and
  if you run a modified version as a service for other people you must publish your
  changes. The `ee/` directory is under a separate commercial licence
  ([ee/LICENSE](ee/LICENSE)). [`legacy/`](legacy/) keeps its original MIT licence.
