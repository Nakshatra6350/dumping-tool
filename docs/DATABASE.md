# The Vyron databases

This guide covers where Vyron keeps its data, what every table is for, how a request
finds the right database, how the database changes over time (migrations), and how to
look inside it yourself.

## 1. The layout

Vyron runs on one MySQL server and uses two kinds of database on it.

```
MySQL 8.4 server                      locally: the Docker container vyron-dev-mysql-1
│                                     address: 127.0.0.1, port 3310
│
├── vyron_platform                     THE MAIN DATABASE. Exactly one.
│     tenants                         the list of workspaces
│     tenant_connections              how to reach each workspace's own database
│     tenant_overrides                settings the platform owner pinned for one workspace
│     platform_settings               the rules for all workspaces
│     platform_storage                the platform's own S3 bucket
│     platform_audit_log              what the platform owner did, and which workspaces appeared
│     platform_audit_heads              (the tip of that record's chain)
│     schema_migrations               which migrations this database has had
│
├── vyron_t_acme                       A WORKSPACE'S DATABASE. One per workspace,
│     users                           named after the workspace's address.
│     sessions                        the people of this workspace, and who is signed in
│     settings                        the settings this workspace chose
│     storage_targets                 this workspace's own S3 bucket
│     audit_log                       everything that happened in this workspace
│     audit_heads                       (the tip of that record's chain)
│     schema_migrations               which migrations this database has had
│
├── vyron_t_globex                     another workspace: same tables, separate data
└── ...
```

One rule decides where anything goes:

- **The main database knows which workspaces exist, how to reach each one, and the rules
  the platform owner sets for all of them. Nothing else.**
- **Everything that belongs to a workspace is in that workspace's own database**,
  its people included: accounts, sessions, settings, its bucket, its activity record, and
  from milestone 2 its database connections, backup jobs and backups.

So the main database holds **no accounts and no sign-ins**. Deleting a workspace's
database, and its rows in `tenants` and `tenant_connections`, removes every trace of it.

A *workspace* is called a **tenant** in the code and in table names. They mean the same
thing.

### Two consequences worth knowing

- **An account belongs to one workspace.** The same email in two workspaces is two
  separate accounts with two separate passwords. There is no table that lists everyone.
- **The platform owner is not a special account.** One workspace is marked as the one
  that runs the installation (`tenants.is_platform`), and its owners are the platform
  owners. They sign in at that workspace's address like anyone else, and see the
  *Platform* section there. The server creates that workspace and its owner by itself the
  first time it starts (see section 6).

### Every workspace has its own MySQL user too

Each workspace's database is reached with a MySQL user created for that workspace alone
(normally the same name as the database, `vyron_t_acme`), which has rights on that one
database and nothing else. Vyron signs in to MySQL as that user whenever it works with
that workspace's data, so one workspace's data cannot be read through another's
connection: MySQL itself refuses.

## 2. How a request finds its database

Every workspace has an address of its own. On your machine that is
`http://acme.localhost:5173`; on a real domain it would be `https://acme.vyrondb.dev`.

```
the address          acme.vyrondb.dev
       │  the web app reads the first part of the address it was opened on
       ▼
the request          X-Tenant: acme          sent with every API call
       │  the server looks the workspace up by that name
       ▼
tenants              slug = 'acme'  →  id
       │
       ▼
tenant_connections   db_name = 'vyron_t_acme', db_user, db_password_enc
       │  the server signs in to MySQL as that workspace's own user
       ▼
vyron_t_acme          users, sessions, settings ...
```

- The **`X-Tenant` header** is how the web app says which workspace a call is for. It is
  on every call, sign-in and sign-up included.
- A request that cannot carry a header, such as a download link, is recognised by the
  **address it was sent to** instead.
- If a request carries both and they disagree, it is refused.
- The sign-in cookie is only ever looked up in the workspace the request named. A cookie
  from one workspace is worth nothing in another.

The rules for addresses (3 to 30 characters; lower-case letters, digits and single
hyphens; a few reserved names such as `www` and `admin`) are in
[`shared/src/workspace.ts`](../shared/src/workspace.ts), used by both the server and the
web app.

A hyphen in an address becomes an underscore in the database name: the workspace
`acme-corp` has the database `vyron_t_acme_corp`.

## 3. Connecting with DBeaver

Start the local services first (`pnpm infra:up`).

In DBeaver choose **Database → New Database Connection → MySQL** and fill in:

| Field | Value |
|---|---|
| Server Host | `127.0.0.1` |
| Port | `3310` |
| Database | leave empty, so every database is listed |
| Username | `root` |
| Password | `vyron_dev_root` |

Then open the **Driver properties** tab and set:

| Property | Value | Why |
|---|---|---|
| `allowPublicKeyRetrieval` | `true` | Without it MySQL 8 answers "Public Key Retrieval is not allowed" |
| `useSSL` | `false` | The local server has no certificate |

Press **Test Connection**, then **Finish**. You will see `vyron_platform`, and one
`vyron_t_<address>` database for each workspace that has been created.

That user and password exist only for the local Docker server. They are set in
[`infra/docker-compose.dev.yml`](../infra/docker-compose.dev.yml) and used by
`DATABASE_URL` in `.env`. A real deployment has its own.

Prefer a terminal? This opens a MySQL prompt inside the container:

```bash
docker exec -it vyron-dev-mysql-1 mysql -uroot -pvyron_dev_root
```

## 4. The main database: `vyron_platform`

IDs are 26-character [ULIDs](https://github.com/ulid/spec), which sort by creation time.
All times are stored in UTC.

### `tenants`: the list of workspaces

| Column | Meaning |
|---|---|
| `id` | The workspace's ID. Other tables refer to a workspace by this |
| `slug` | **The workspace's address**: `acme` in `acme.vyrondb.dev`. Unique. This is what the `X-Tenant` header carries |
| `name` | Its display name, for example "Acme Inc" |
| `status` | `provisioning` while its database is being created, then `active`. Also `suspended`, `pending_deletion`, `deleted` |
| `plan` | The plan it is on (`free` for now) |
| `is_platform` | `1` for the one workspace that runs the installation, empty (`NULL`) for every other. A unique index guarantees there is only one. Only the server sets it, when it creates that workspace at its first start |
| `schema_version` | **The newest migration its database has had**, for example `0000_initial` |
| `migrated_at` | When that migration was applied |
| `suspended_at`, `suspended_reason` | Set while a workspace is suspended |
| `created_at`, `updated_at` | Times |

There is nothing secret in this table.

### `tenant_connections`: how to reach each workspace's database

One row per workspace. This is the only place that says where a workspace's data lives.

| Column | Meaning |
|---|---|
| `tenant_id` | The workspace |
| `db_name` | **The name of its database**, for example `vyron_t_acme` |
| `db_user` | The MySQL user that may reach that database, and only that one |
| `db_password_enc` | That user's password, encrypted with the master key |
| `data_key_enc` | The workspace's own encryption key, encrypted with the master key. It protects the secrets kept inside the workspace's database, such as S3 keys |
| `created_at`, `updated_at` | Times |

Deleting a row in `tenants` removes its row here and in `tenant_overrides` with it.

### `tenant_overrides`: settings pinned for one workspace

A row here means the platform owner has fixed a setting for that workspace, and the
workspace cannot change it. `key` is the setting (for example `storage.mode`) and `value`
its value.

### `platform_settings`, `platform_storage`, `platform_audit_log`, `platform_audit_heads`

These hold the **platform's own** values: the rules for all workspaces, the platform's S3
bucket, and the record of what the platform owner did.

They have exactly the same columns as `settings`, `storage_targets`, `audit_log` and
`audit_heads` in a workspace's database, which are described in the next section. The
same code works on both sets; only the names differ, so that it is always obvious in
which database you are looking.

What is written to `platform_audit_log`:

- a workspace was created (which one, not by whom: people are not recorded here)
- the platform owner changed a rule for all workspaces
- the platform owner pinned a setting for one workspace, or released it
- the platform owner saved or tested the platform's S3 bucket

Sign-ins and everything else that happens *inside* a workspace are in that workspace's
own `audit_log`.

## 5. A workspace's database: `vyron_t_<address>`

### `users`: the people of this workspace

| Column | Meaning |
|---|---|
| `id` | The person's ID |
| `email` | Sign-in address. Unique within this workspace |
| `name` | Display name |
| `password_hash` | The password, hashed with scrypt. The password itself is never stored |
| `role` | `owner`, `admin`, `operator`, `auditor` or `viewer`. The person who created the workspace is its `owner` |
| `locale`, `timezone` | The person's language and timezone |
| `email_verified_at` | Reserved for email verification (not built yet) |
| `last_login_at`, `created_at`, `updated_at` | Times |

There is no separate membership table: an account belongs to this workspace and no
other, so its role is simply a column.

### `sessions`: who is signed in

| Column | Meaning |
|---|---|
| `token_hash` | A hash of the sign-in cookie. The cookie value itself is never stored, so a copy of this table cannot be used to sign in |
| `user_id` | Who is signed in. Deleting a person removes their sessions |
| `ip`, `user_agent` | Where the sign-in came from |
| `created_at`, `last_seen_at`, `expires_at` | Times. A session past `expires_at` is ignored |

### `settings`: what this workspace chose

| Column | Meaning |
|---|---|
| `key` | The setting, for example `storage.mode` |
| `value` | Its value, as JSON |
| `updated_by`, `updated_at` | Who changed it last, and when |

A setting with no row here uses the platform's value. See
[CONFIGURATION.md](CONFIGURATION.md#how-a-value-is-decided) for the order.

### `storage_targets`: the S3 buckets backups can go to

| Column | Meaning |
|---|---|
| `id` | The bucket record's ID. Every stored backup remembers which one it was written to |
| `kind` | `s3` |
| `status` | `active`, or `retired` once it has been replaced. A retired bucket is kept so that backups written to it earlier can still be read |
| `config` | Bucket name, region, endpoint and folder. Not secret |
| `secrets_enc` | The access keys, encrypted with this workspace's own key |
| `access_key_id_hint` | The last characters of the access key ID, so you can tell which key is saved |
| `last_check_at`, `last_check_ok`, `last_check_detail` | The result of the last connection test |

### `audit_log`: the activity record

One row for every change, never updated or deleted.

| Column | Meaning |
|---|---|
| `seq` | Entry number: 1, 2, 3 ... with no gaps |
| `ts` | When it happened |
| `actor_type`, `actor_id`, `actor_label` | Who did it: a person (`user`), Vyron itself (`system`), or the platform owner (`platform`). The email is copied in, so the entry still says who acted after the account is gone |
| `action` | What was done, for example `auth.login` or `storage.target.saved` |
| `target_type`, `target_id` | What it was done to |
| `ip`, `user_agent`, `request_id` | Where the request came from |
| `metadata` | Details, such as the value before and after. Never a secret |
| `prev_hash` | The `hash` of the entry before this one |
| `hash` | A hash of this entry together with `prev_hash` |

Because every entry includes the hash of the one before it, changing or removing any
entry breaks the chain from that point on, and the Activity page says so.

### `audit_heads`: the tip of the chain

One row, holding the number and hash of the newest entry. It is locked while an entry is
added, so two entries can never take the same number. It is also how a deleted *last*
entry is noticed.

## 6. Creating a workspace

Creating a workspace at `acme` does this, in order:

1. Reserves the address: a row in `tenants` with status `provisioning`, and its row in
   `tenant_connections`. If someone else has the address, it stops here.
2. Creates the database `vyron_t_acme` and the MySQL user that owns it.
3. Applies every migration in `migrations/tenant/` to it.
4. Creates the first account in its `users` table, as `owner`.
5. Marks the workspace `active`.

If any step fails, everything created so far is removed and the address is free again.
Vyron only ever removes a database it created itself: if a database with that name was
already there, the address is reported as unavailable and that database is not touched.

If the server stops half way, the address stays reserved for five minutes and is then
given back the next time somebody asks for it.

### The platform owner's workspace

The workspace that runs the platform is created by the same steps, but by the server
itself, not by a visitor. **Every time the server starts** it checks whether the
installation has an owner (a row in `tenants` with `is_platform = 1`):

| What it finds | What it does |
|---|---|
| An owner exists | Nothing. This is every start after the first, and every redeploy |
| No owner, and `.env` names one | Creates the workspace, its database and the owner's account, and marks it `is_platform = 1` |
| No owner, and `.env` names none | Nothing. Vyron says it is not set up yet, and nobody can create a workspace |

The three settings are `PLATFORM_WORKSPACE` (its address), `PLATFORM_OWNER_EMAIL` and
`PLATFORM_OWNER_PASSWORD`. They are used once per database and never read again after
that, so changing the password in the app is permanent. Signing up never makes anyone
the platform owner.

## 7. Migrations

A migration is a file of SQL that changes the database: it adds a table, a column, an
index. They live in one folder:

```
backend/migrations/
  platform/                 applied to the main database
    0000_initial.sql
  tenant/                   applied to EVERY workspace database
    0000_initial.sql
```

Files are named `NNNN_what_it_does.sql` and are applied in number order. (The `meta`
folders beside them belong to the tool that writes the files. Leave them alone.)

### When they run

**Every time the server starts**, and when you run `pnpm db:migrate`:

1. The main database is checked. Any migration in `platform/` it has not had is applied.
2. Every workspace whose database is behind gets the migrations in `tenant/` it is missing.
3. A workspace created later gets all of them when its database is created.

A migration is applied to a database **once**. Starting the server again applies nothing.

### Where that is recorded

Every database keeps its own record, in a table named `schema_migrations`: one in the
main database, and one in each workspace's database.

| Column | Meaning |
|---|---|
| `name` | The migration, for example `0000_initial` |
| `checksum` | A fingerprint of the file as it was when it ran |
| `applied_at` | When it ran on this database |
| `duration_ms` | How long it took |

The main database also notes each workspace's position in `tenants.schema_version`, so at
start-up Vyron can find the workspaces that are behind with one query instead of opening
every database.

### Adding a migration

1. Change the table definitions in `backend/src/db/`: `platform/schema.ts` for the main
   database, `tenant/schema.ts` for workspace databases, `common.ts` for the shapes both
   have.
2. Write the migration files, giving them a name that says what they do:

   ```bash
   pnpm db:generate add_backups
   ```

   A file appears only in the set whose tables changed.
3. Read the SQL that was written. You are the last check before it runs.
4. Restart the server, or run `pnpm db:migrate`. It is applied and recorded everywhere.
5. Commit the new files with your change.

### Rules that keep this safe

- **Never edit a migration that has run anywhere.** Other databases already have the old
  version and would silently differ. Vyron checks: if a file no longer matches the
  fingerprint recorded when it ran, the server refuses to start and names the file. Add a
  new migration instead.
- **MySQL cannot undo a half-finished table change.** If a migration fails part way, it
  is not recorded, and the error says which statement failed and on which database. If
  it was the main database, the server stops there. If it was one workspace, the other
  workspaces carry on. Fix the cause and start again: the migration is retried.
- **Several servers can start at once.** Each database is locked while it is migrated, so
  the work is done once.
- **An older release keeps running against a newer database.** That is what makes a
  rolling update possible. So remove a column in two releases: stop using it first, drop
  it in the next.
- To run migrations as a separate deployment step instead of at start-up, set
  `AUTO_MIGRATE=false` and call `pnpm db:migrate` yourself.

## 8. Check it yourself

Run these in DBeaver. They assume a workspace at the address `acme`.

```sql
-- Every workspace: its address, whether it runs the platform, and the migration it is at
SELECT slug, name, status, is_platform, schema_version, migrated_at
FROM vyron_platform.tenants;

-- Where each workspace's data lives
SELECT t.slug, c.db_name, c.db_user
FROM vyron_platform.tenants t
JOIN vyron_platform.tenant_connections c ON c.tenant_id = t.id;

-- The main database has no accounts: this lists its tables
SHOW TABLES FROM vyron_platform;

-- The people of one workspace, and who is signed in
SELECT email, name, role, last_login_at FROM vyron_t_acme.users;
SELECT user_id, ip, created_at, expires_at FROM vyron_t_acme.sessions;

-- What happened in that workspace, newest first
SELECT seq, ts, actor_label, action FROM vyron_t_acme.audit_log ORDER BY seq DESC LIMIT 20;

-- What happened at platform level
SELECT seq, ts, actor_type, actor_label, action, metadata
FROM vyron_platform.platform_audit_log ORDER BY seq DESC LIMIT 20;

-- Which migrations each database has had
SELECT name, applied_at, duration_ms FROM vyron_platform.schema_migrations;
SELECT name, applied_at, duration_ms FROM vyron_t_acme.schema_migrations;
```

Or ask Vyron which migrations every database has had:

```bash
pnpm db:status
```

## 9. Starting again locally

```bash
pnpm db:reset
```

This removes every workspace database and its MySQL user, removes the main database,
empties local backup storage, then creates a fully migrated main database and, from the
settings in `.env`, the platform owner's workspace and account again. It refuses to run
in production or against a database that is not on your machine.

## 10. In production

The layout is identical: one main database and one database per workspace, on a managed
MySQL server such as Amazon RDS. Three things to know:

- `DATABASE_URL` needs a MySQL user that can create databases and users, because every
  new workspace creates both. If you would rather the everyday connection had fewer
  rights, put the powerful one in `DATABASE_ADMIN_URL`; it is used only to create and
  remove workspace databases.
- Back up the main database **and** keep `MASTER_KEY` somewhere separate.
  `tenant_connections` holds each workspace's encrypted database password and encryption
  key, and `MASTER_KEY` is what opens them. Losing either makes workspace data
  unreachable.
- Today every workspace database is on the same server as the main one.
  `tenant_connections` is the only place that says where a workspace's data lives, so
  giving a large customer a server of their own later means adding a host to its row
  there, not restructuring.
