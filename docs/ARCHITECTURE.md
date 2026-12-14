# How Vyron is built

This document explains how the parts of Vyron fit together and why they are built that way.
It describes what exists at the end of milestone 1. Section 9 sketches what milestone 2
adds, and is marked as a plan. For the tables themselves and for migrations, see
[DATABASE.md](DATABASE.md).

Words used here:

- **Workspace** (in code: *tenant*): one organisation using Vyron. Its data is separate
  from every other workspace.
- **Workspace address**: the short name a workspace is reached by, such as `acme`. It is
  the first part of its web address (`acme.vyrondb.dev`), what every request names the
  workspace by, and the name of its database.
- **Platform owner**: the person who runs the Vyron installation: an owner of the one
  workspace that runs the platform, which the server creates itself from its settings.
- **Platform database**: the one shared database. It knows which workspaces exist, how to
  reach each one's own database, and the rules the platform owner sets. It holds no
  accounts.

## 1. The shape of the system

```
 Browser
    │  the front page (vyrondb.dev) or a workspace's own address (acme.vyrondb.dev);
    │  every API call says which workspace it is for
    ▼
 frontend/            React app. In development Vite serves it and forwards /api to
    │                 the backend. In production the backend serves the built files.
    ▼
 backend/src/api/     The HTTP layer (Express). Thin: works out the workspace, reads the
    │                 session, checks the permission, validates the input, calls a
    │                 service, shapes the reply.
    ▼
 backend/src/*        One folder per subject: auth, tenancy, storage, settings, audit.
    │                 No HTTP in these, so workers and command-line tools use exactly
    │                 the same code as the API.
    ├── MySQL         main database  +  one database per workspace
    ├── Redis         rate-limit counters (queues and live updates in milestone 2)
    ├── Storage       local disk or S3, behind one interface
    └── Mail          SMTP (Mailpit locally)

 shared/              Types, validation rules and the list of settings, imported by
                      both sides so they cannot drift apart.
```

The backend is one package with several ways in: `api/server.ts` starts the API, the
files in `cli/` are commands, and milestone 2 adds a worker. They all call the same
services. The rule that keeps this tidy: **only `api/` knows about HTTP.**

`createCore(config)` in [`backend/src/core.ts`](../backend/src/core.ts) builds every
service once and wires them together. The API builds one core at start-up; tests build
their own against a throwaway database.

## 2. Workspaces and isolation

There are two kinds of database.

| | Platform database | Workspace database |
|---|---|---|
| How many | One | One per workspace |
| Holds | The list of workspaces, how to reach each one's database, the platform owner's rules, the platform's own bucket and activity record | Everything that belongs to that workspace: its accounts and sessions, settings, storage targets and activity record. From milestone 2: connections, jobs, backups, restores |
| Reached as | The application's own MySQL user | A MySQL user that belongs to that workspace alone |

**The platform database holds no accounts.** People exist only inside their workspace's
database, so removing that database removes every trace of them, and nothing a workspace
owns ever sits in a table shared with another workspace.

The second row of the "reached as" column is the other important part. When a workspace
is created at the address `acme`,
[`TenantService.provision`](../backend/src/tenancy/tenants.ts) does this:

1. Reserves the address: a row in `tenants`, and a row in `tenant_connections` holding the
   database name, a random password and a new random encryption key (both encrypted).
2. Creates a database named after the address, `vyron_t_acme`.
3. Creates a MySQL user for it and grants that user access to that one database and
   nothing else.
4. Applies the workspace migrations and starts its activity record.
5. Creates the first account, its owner, inside the new database.
6. Opens the workspace for use.

If any step fails, everything created so far is removed and the address is free again.
Because database names are no longer random, two details matter here: Vyron only removes
what that attempt created itself, so a database that already had that name is never
touched; and an attempt cut short by a restart gives its address back after five minutes.

### The workspace that runs the platform

One workspace is marked as the one that runs the installation (`tenants.is_platform`),
and its owners are the platform owners. It is created by the same steps, but only ever
by the server itself: every time it starts,
[`AuthService.ensurePlatformOwner`](../backend/src/auth/service.ts) checks whether the
installation has its owner.

- If it has, nothing happens. Restarts and new releases never touch it, and the settings
  are not read again, so a password changed in the app stays changed.
- If it has not, the workspace and account named in the settings
  (`PLATFORM_WORKSPACE`, `PLATFORM_OWNER_EMAIL`, `PLATFORM_OWNER_PASSWORD`) are created.
- If the settings name nobody, the installation stays closed: the web app says it is not
  set up, and nobody can create a workspace.

No request can create or claim the platform's workspace. That closes a known weakness of
"the first account to sign up is the administrator": on a public address, a stranger who
arrives before the real owner would otherwise own the installation. A unique index
allows one such workspace, so several servers starting together still create it once.

From then on, Vyron reads and writes a workspace's data **signed in to MySQL as that
workspace's user**. A bug that builds the wrong query cannot leak another workspace's
data, because MySQL refuses the query. The integration tests prove this by trying to
read, write, drop and even list another workspace's database and expecting MySQL's
"access denied".

Two details that are easy to get wrong:

- In a MySQL `GRANT`, `_` in a database name is a wildcard. The name is escaped, so a grant
  on `vyron_t_abc` cannot also match `vyronxtxabc`.
- Connection pools are kept per workspace and closed when idle, so a thousand workspaces
  do not mean a thousand open pools.

Deleting a workspace drops its database and its MySQL user and removes its rows, which
hold the only copy of its encryption key. Whatever that key protected can no longer be
read by anyone.

### How a request finds its workspace

Each workspace is reached at its own address: `acme.vyrondb.dev`, or
`acme.localhost:5173` on a developer's machine. The installation's own address
(`vyrondb.dev`) is the front page, where a workspace is chosen or created.

- The web app reads the workspace from the address it was opened on and sends it with
  every API call in the **`X-Tenant` header**.
- A request that cannot carry a header, such as a download link, is recognised by the
  **host it was sent to**.
- When both are present they must agree, or the request is refused.

[`tenancy/address.ts`](../backend/src/tenancy/address.ts) holds that rule, and
[`shared/src/workspace.ts`](../shared/src/workspace.ts) holds what an address may look
like, shared with the web app so the two cannot disagree. The middleware then looks the
workspace up, and everything after it (the origin check, the session, the routes) works
inside that one workspace.

The header exists as well as the host so that Vyron keeps working behind a proxy that
replaces the host name, and so that scripts and tests can call the API without DNS.

## 3. Secrets and encryption

```
 MASTER_KEY (environment)            the only secret that lives outside the database
      │  wraps
      ▼
 workspace data key (random, 32 bytes)   stored wrapped, one per workspace
      │  encrypts
      ▼
 that workspace's secrets: its S3 keys today; database passwords from milestone 2
```

- Encryption is AES-256-GCM. Each value is also bound to a *context* (which workspace,
  which record), so an encrypted value copied onto a different record fails to decrypt.
- The component that holds the master key is the `KeyProvider`
  ([`crypto/keys.ts`](../backend/src/crypto/keys.ts)). Today it reads `MASTER_KEY`
  from the environment. At deploy time an AWS KMS version replaces it; nothing that calls
  it changes.
- Passwords are hashed with scrypt, never stored. A password hashed with an older, weaker
  setting is re-hashed the next time its owner signs in.
- Secrets are never written to the activity record or the logs. The record for a saved
  bucket contains where the bucket is, not its keys. The web app is only ever sent the
  last few characters of an access key ID.

**Losing `MASTER_KEY` means losing every stored secret.** Back it up.

## 4. Two kinds of configuration

| | Where it lives | Who changes it | Example |
|---|---|---|---|
| What the server needs in order to start | Environment variables | Whoever deploys Vyron | Database address, master key, ports |
| How the product behaves | The database, edited in the admin panel | The platform owner and workspace admins | Where backups are stored, S3 bucket details, whether sign-ups are open |

Storage is in the second group on purpose. Switching a workspace from local disk to S3
is a click in the panel, takes effect immediately, is recorded, and needs no restart.

Product settings are layered. For any setting, the first of these that has a value wins:

1. **Pinned for one workspace** by the platform owner. The workspace cannot change it.
2. **Chosen by the workspace**, if the setting is one workspaces may change.
3. **Platform default**, set by the platform owner.
4. **Built-in default**, from the code.

Every setting is declared once, in
[`shared/src/settings.ts`](../shared/src/settings.ts), with its type,
allowed values and default. The API validates against that list and the web app renders
from it. [CONFIGURATION.md](CONFIGURATION.md) lists them all and shows how to add one.

## 5. Storage

### One interface, two implementations

Everything that stores or fetches a backup goes through `StorageDriver`
([`storage/types.ts`](../backend/src/storage/types.ts)): `put`, `read`, `exists`,
`delete` and `signedDownloadUrl`. There is a driver for local disk and one for S3. The
S3 driver works with Amazon S3 and with S3-compatible services (Backblaze B2, Cloudflare
R2, MinIO, RustFS). Uploads are streamed in parts, so a large backup is never held in
memory.

### Three modes

| Mode | Backups go to | Set up by |
|---|---|---|
| `local` | The Vyron server's disk | Nobody. Always available |
| `platform_s3` | An S3 bucket run by the platform | The platform owner |
| `own_s3` | An S3 bucket the workspace owns | That workspace's admin |

### Who decides

The platform owner sets a default mode and which modes workspaces may choose, and can pin
one workspace to a mode. Each workspace's admin chooses among the allowed modes. The mode
in effect is worked out like this:

1. If the workspace is pinned, the pinned mode.
2. Otherwise the workspace's own choice, if it is still allowed and still working.
3. Otherwise the platform default.
4. If none of those is usable, local disk, and the workspace is told why.

The web app shows which of these applied, so nobody has to guess why their backups go
where they go.

### A bucket is tested before it is saved

Saving S3 details runs four checks against the real bucket: write a file, read it back,
download it through a signed link, delete it. The details are saved only if all four
pass, and the person sees each step and, on failure, the reason in plain words ("The
secret access key is incorrect"). The same test can be re-run at any time.

### Switching never strands a backup

Writing an object returns its exact location: which scope (platform or workspace), which
kind (local or S3), which saved bucket, and its key. Reading always goes by that recorded
location, never by "wherever storage points today". From milestone 2 the location is
saved with each backup, so changing the mode, or pointing at a different bucket, affects
new backups only. A bucket that is replaced is marked *retired* rather than deleted, so
objects written to it earlier can still be read and downloaded. The integration tests
write an object, switch storage, and read the object back.

### Downloads

A download is always a time-limited signed link that needs no session:

- For S3 it is a presigned URL, so the file goes from the bucket straight to the browser
  and never passes through Vyron.
- For local disk it is a link signed by Vyron (`SIGNING_KEY`) and served by the API.

Both expire. The lifetime is a setting (1 minute to 1 hour, 5 minutes by default).

### Protecting the server from the addresses people type in

A workspace admin types an S3 endpoint and the server then connects to it. On a shared
deployment that must not be usable to reach the server's own network, so an endpoint
that resolves to a private, loopback or link-local address is refused, and `https` is
required. Local development and self-hosting legitimately use private addresses, so the
check is relaxed there (`ALLOW_PRIVATE_NETWORK_TARGETS`).

## 6. The activity record

Every change is written to an append-only log. There is one for the platform
(`platform_audit_log`, in the platform database) and one inside each workspace
(`audit_log`), with the same structure. What happens inside a workspace, sign-ins
included, is written to that workspace's own log. The platform's log records what the
platform owner did and which workspaces were created, and names no workspace's people.

The audit, settings and storage services serve both sets of tables. They are told which
by a `DataScope` ([`db/scope.ts`](../backend/src/db/scope.ts)): a database plus the
names its tables have there.

Each entry stores a hash of *itself plus the previous entry's hash*. Change one field of
one old entry and its hash no longer matches; delete an entry and the chain has a gap;
insert one and the hashes after it are wrong. `verify` walks the chain and reports the
first entry where it breaks. The web app shows the result on the Activity page.

Details that matter:

- Entries are numbered. Writing one locks a single "head" row, so two requests at the
  same moment cannot both claim the same number.
- The hash is computed over a canonical form of the entry (keys sorted at every level),
  because MySQL reorders keys inside JSON.
- An entry records who (a person, the system, or the platform owner), from which address,
  in which request, what they did, and to what.
- Exporting the record is itself recorded.

What this does not yet do: the chain's latest hash is not published anywhere outside the
database, so someone with full control of the database could rebuild the whole chain. The
plan covers this with a daily digest written to write-once storage.

## 7. Accounts and access

- **Accounts belong to one workspace.** An account is a row in its workspace's own
  `users` table, with its role. The same email in two workspaces is two accounts with
  two passwords. There is no shared list of people.
- **Sessions.** Signing in creates a random token. The browser gets it in a cookie that
  scripts cannot read (`HttpOnly`), that other sites cannot send (`SameSite=Lax`), and
  that belongs to that workspace's address alone. The workspace's database stores only a
  hash of it, so a copy of the database contains no usable sessions. The token is only
  ever looked up in the workspace the request named, so it is worth nothing anywhere
  else. Changing a password signs out every other device.
- **Requests from other sites.** A browser request that changes something is refused
  unless its `Origin` header is the address of the workspace it is for. Another
  workspace's address counts as another site. Together with the cookie rule above,
  another website cannot act as a signed-in person.
- **Guessing.** Sign-in, sign-up, bucket tests and downloads are rate limited. The counters
  are in Redis so they hold across several API servers, and fall back to memory if Redis
  is down rather than switching off.
- **Not revealing who has an account.** A wrong password and an unknown email produce the
  same reply and take about the same time.
- **Roles.** Owner, admin, operator, auditor and viewer. Each is a fixed list of
  permissions in [`shared/src/permissions.ts`](../shared/src/permissions.ts).
  The API checks the permission on every route. The web app hides what a person cannot
  do, but that is a courtesy, not the protection.
- **The platform owner** is whoever has the owner role in the workspace that runs the
  installation (`tenants.is_platform`), which the server creates from its settings at its
  first start (see section 2). They use the platform section from that workspace's
  address. It is closed to everyone else, and signing up never grants it.
- **Browser hardening.** Responses carry a content security policy that only allows
  scripts, styles, fonts and connections from Vyron's own address. Fonts are bundled with
  the app rather than loaded from a font service, so no third party learns of a visit.

## 8. The web app

- **Structure.** One folder per feature under `frontend/src/features`. Shared building
  blocks (buttons, fields, cards) are in `components/ui.tsx`.
- **Starting up.** An installation that has no owner yet says so and offers nothing
  else. Otherwise the app answers three questions in order
  ([`app/App.tsx`](../frontend/src/app/App.tsx)): where is this page (the front page, or
  a workspace's address), is there a workspace here (if not, it can be created here),
  and who is signed in to it. From the first answer on, every API call carries the
  workspace in the `X-Tenant` header.
- **Routing.** Inside a workspace, routes have guards: the sign-in page redirects a
  signed-in person, the app redirects a signed-out one, and the platform section
  redirects anyone who is not the platform owner. A page that fails gets an error screen
  without taking the menu down with it; an unknown address gets a "not found" page; and
  if the server cannot be reached the app says so instead of pretending nobody is signed
  in.
- **Preferences travel.** A browser keeps the chosen language and theme per address, so
  links between the front page and a workspace carry them along.
- **Languages.** English is the source. Every other language must have exactly the same
  keys, which the compiler enforces. A test checks what the compiler cannot see: that
  each translation fills in the same values as the English text.
- **Time.** Stored in UTC, shown in the reader's timezone and language.
- **Appearance.** The colours and components come from the design tokens in
  `styles/app.css`. See [BRAND.md](BRAND.md). Dark and light themes, and layouts that
  work from a phone up.

## 9. What milestone 2 adds (plan)

Nothing in this section is built yet.

**Backup engines as plug-ins.** PostgreSQL and MySQL come first. MongoDB, SQL Server,
SQLite, Redis, Cassandra and ClickHouse follow. They do not all back up the same way, so
the engine interface is designed around three shapes of output rather than assuming a
single dump file:

| Shape | Example | What the engine hands over |
|---|---|---|
| One stream | `pg_dump`, `mysqldump`, `mongodump --archive` | A stream, which Vyron compresses and stores |
| Several files | Cassandra snapshots, a Redis RDB plus AOF | A list of files, stored as one backup with a manifest |
| Straight to storage | ClickHouse `BACKUP ... TO S3`, SQL Server `BACKUP TO URL` | The database writes to the bucket itself; Vyron records what was written |

Each engine will declare what it needs to connect (which drives the form in the web
app), how to test a connection, how to list databases, how to back up and how to
restore. Adding an engine should mean adding one folder and one line in a registry, with
no change to storage, scheduling, downloads or the web app. The storage layer above was
written with this in mind: it knows nothing about databases.

**Also in milestone 2:** a job queue and workers (so backups run outside the API), a
scheduler, downloads through the signed links described above, and restore.

**Milestone 3:** dashboard, notifications, team members and invitations, and a wider
activity view.

**Deployment** comes after that. The local services map one-to-one onto AWS (see the
table in the [README](../README.md)), which is why nothing in the code is specific to
running locally.

## 10. How it is tested

| Kind | What it covers | Needs |
|---|---|---|
| Unit | Encryption, hashing, settings rules, local storage, date and timezone helpers, translation completeness | Nothing |
| Integration (services) | The platform owner created once from the settings and never by a sign-up, which tables exist in which database, workspace isolation at the MySQL level, never removing a database Vyron did not create, tamper detection, layered settings, storage switching and old objects staying readable, presigned links, accounts per workspace, the reset tool | The local Docker services |
| Integration (API) | Naming the workspace by header and by address, cookies that work in one workspace only, cross-site refusal, permissions, the platform section, signed local downloads, CSV export, rate limiting | The local Docker services |
| Integration (migrations) | Each migration runs once per database and is recorded; new and old workspaces end up identical; one failure does not stop the rest; an edited migration is refused; two servers starting together do the work once | The local Docker services |
| Smoke (production build) | The built server, started the way a deployment starts it: finds its files, migrates, serves the website with the right caching, creates the platform owner from its settings, lets a visitor create a workspace at its address, survives a restart without creating anything twice | The local Docker services and `pnpm build` |

Each integration test file creates its own platform database and workspace prefix and
removes them afterwards, so tests never touch development data. Linting includes a rule
that catches a forgotten `await`, because in a backup tool that means work reported as
done that is not.

## 11. Known limits at this milestone

- No email verification, password reset or two-factor sign-in yet.
- Sign-in attempts are limited per network address, not yet per account.
- A workspace has one account, its owner, until invitations are built. Someone in two
  workspaces has an account in each.
- Every workspace needs its own host name, so a deployment needs a wildcard DNS record
  and certificate (see [DEPLOYMENT.md](DEPLOYMENT.md)).
- The private-address check on S3 endpoints resolves the name once, when the details are
  saved. It needs to be tied to the connection itself before Vyron is offered as a shared
  hosted service.
- The activity record's latest hash is not yet anchored outside the database (see
  section 6).
- The master key comes from the environment. AWS KMS replaces it at deploy time.
