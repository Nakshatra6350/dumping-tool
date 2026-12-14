# Configuring Vyron

Vyron is configured in two places, and it matters which is which.

| | Environment variables | Settings in the admin panel |
|---|---|---|
| What they are for | What the server needs in order to **start** | How the product **behaves** |
| Stored in | The `.env` file, or the host's environment | The database |
| Changed by | Whoever deploys Vyron | The platform owner and workspace admins |
| Takes effect | After a restart | Immediately |
| Recorded in the activity record | No | Yes, with who changed what from what to what |

**Where backups are stored, and every S3 detail, is a setting in the admin panel.** There
is no environment variable that switches storage. The only storage-related environment
variable is the folder used by the local-disk option.

## 1. Environment variables

Copy `.env.example` to `.env`. In development every variable has a working default, so
an empty `.env` runs.

### Addresses

| Variable | Default | Meaning |
|---|---|---|
| `NODE_ENV` | `development` | `development`, `test` or `production` |
| `APP_URL` | `http://localhost:5173` | The address people open: the front page, where a workspace is chosen or created. **Each workspace lives at its own address in front of it**: `http://localhost:5173` serves `http://acme.localhost:5173`, and `https://vyrondb.dev` serves `https://acme.vyrondb.dev`. It must be a host name (not an IP address) with nothing after it. Also used in emails and to decide which site may send requests. See [DEPLOYMENT.md](DEPLOYMENT.md#addresses-one-for-the-installation-one-for-each-workspace) |
| `API_URL` | `http://localhost:4000` | Public address of the API. Used to build download links for local-disk storage |
| `API_PORT` | `4000` | Port the API listens on |

### Database and Redis

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | Local Docker MySQL | The main database: the list of workspaces and the platform's own rules. This MySQL user must be able to create databases and users, because every workspace gets its own |
| `DATABASE_ADMIN_URL` | Same as `DATABASE_URL` | Optional. A more privileged connection used only for creating and deleting workspace databases, so the everyday connection can have fewer rights |
| `TENANT_DB_PREFIX` | `vyron_t_` | Each workspace's database is named with this prefix followed by the workspace's address: `vyron_t_acme`. Do not change it once workspaces exist |
| `REDIS_URL` | `redis://127.0.0.1:6380` | Redis or Valkey |
| `AUTO_MIGRATE` | On | Apply migrations that have not run yet at start-up, to the main database and every workspace database (see [DATABASE.md](DATABASE.md#5-migrations)). Set to `false` to run `pnpm db:migrate` as a separate deploy step instead |

### Keys

| Variable | Default | Meaning |
|---|---|---|
| `MASTER_KEY` | A fixed development value | Protects every stored secret. **Required in production**, 32 characters or more. If it is lost, workspace databases and saved S3 keys can no longer be opened. Back it up somewhere separate from the database |
| `SIGNING_KEY` | A fixed development value | Signs download links for local-disk storage. **Required in production**, 32 characters or more. Changing it invalidates links already issued, nothing else |

Generate a key with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

The server refuses to start in production without both keys.

### The platform owner

Somebody has to run the installation: set the rules for every workspace, and decide
whether new ones can be created. That is the owner of one particular workspace, and the
server creates both by itself.

| Variable | Example | Meaning |
|---|---|---|
| `PLATFORM_WORKSPACE` | `acme` | The address of the workspace that runs the platform: `acme` in `acme.vyrondb.dev`. The usual rules for addresses apply |
| `PLATFORM_OWNER_EMAIL` | `you@example.com` | The owner's sign-in email |
| `PLATFORM_OWNER_PASSWORD` | | The owner's first password, 10 characters or more |
| `PLATFORM_WORKSPACE_NAME` | `Acme` | Optional. The workspace's display name. Defaults to the address |
| `PLATFORM_OWNER_NAME` | `Platform owner` | Optional. The owner's display name |

**Every time the server starts** it checks whether the installation has its owner.

- **It has.** Nothing happens. This is every start after the first one: restarting and
  deploying a new version create nothing and change nothing. These settings are not read
  again, so a password changed from *Profile* stays changed, and you may delete the
  three lines once you have signed in.
- **It has not, and these settings name one.** The workspace is created, with its own
  database, and the owner's account inside it.
- **It has not, and they name nobody.** Nothing is created. The website says Vyron is not
  set up yet and nobody can create a workspace, so a stranger who finds a new
  installation first gains nothing.

Set the address, the email and the password together, or none of them.

The password in `.env.example` is only accepted while `APP_URL` is on `localhost`. On any
other address the server refuses to start with it, so an example password can never guard
a real installation.

Creating a workspace by signing up never makes anyone the platform owner.

### Accounts

| Variable | Default | Meaning |
|---|---|---|
| `SESSION_TTL_DAYS` | `7` | How long a sign-in lasts (1 to 90) |
| `PASSWORD_HASH_COST` | `17` | Work factor for password hashing, as a power of two. Leave it alone unless you have measured |

### Storage and network

| Variable | Default | Meaning |
|---|---|---|
| `STORAGE_LOCAL_DIR` | `./data/storage` | Folder used by the local-disk storage option. Relative paths start at the project root |
| `TRUST_PROXY_HOPS` | `1` in production | How many reverse proxies or load balancers are in front of the server. The visitor's address, used for rate limits, is read from the header they add. Set `0` if the server is reached directly |
| `ALLOW_PRIVATE_NETWORK_TARGETS` | On, except in production | Whether addresses typed in by workspace admins (S3 endpoints today) may point at private or internal addresses. **Keep it off on a shared, hosted deployment.** Turn it on when self-hosting next to your own MinIO or similar |

### Email

| Variable | Default | Meaning |
|---|---|---|
| `MAIL_DRIVER` | `console` | `console` only logs the message, so nothing is sent by accident. `smtp` sends |
| `SMTP_HOST`, `SMTP_PORT` | `127.0.0.1`, `1025` | The SMTP server. The defaults are the local Mailpit |
| `SMTP_SECURE` | `false` | Use TLS from the start of the connection |
| `SMTP_USER`, `SMTP_PASS` | Empty | Credentials, if the server needs them |
| `MAIL_FROM` | `Vyron <no-reply@vyron.local>` | The sender shown on emails |

### Diagnostics

| Variable | Default | Meaning |
|---|---|---|
| `LOG_LEVEL` | `debug` in development, `info` in production | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent` |
| `VYRON_MIGRATIONS_DIR` | `backend/migrations` | Where the migration files are, if they have been moved in a packaged deployment |
| `VYRON_WEB_DIST_DIR` | `frontend/dist` | Where the built website is, if it is not in the usual place |

## 2. Settings in the admin panel

Every setting is declared once in
[`shared/src/settings.ts`](../shared/src/settings.ts).

| Setting | Values | Default | Who may change it |
|---|---|---|---|
| `storage.mode` | `local`, `platform_s3`, `own_s3` | `local` | Platform owner sets the default. Each workspace may choose its own, within the allowed options |
| `storage.allowed_modes` | Any of the three | All three | Platform owner only |
| `storage.download_url_ttl_seconds` | 60 to 3600 | 300 | Platform owner sets the default. Each workspace may choose its own |
| `signup.enabled` | on, off | on | Platform owner only. Whether new workspaces can be created. There is no screen for it yet; it can be changed through the API (`PUT /api/v1/platform/settings/signup.enabled`). Nothing can be created until the installation has its owner |

### How a value is decided

For each setting, the first of these that has a value wins:

1. **Pinned for one workspace** by the platform owner. The workspace sees the value and
   that it is locked, and cannot change it.
2. **Chosen by the workspace**, if workspaces are allowed to change that setting.
3. **Platform default**, set by the platform owner.
4. **Built-in default**, from the table above.

## 3. Storage, step by step

### As the platform owner: *Platform → Storage rules*

The *Platform* section appears for owners of the workspace that runs the installation
(the one named by `PLATFORM_WORKSPACE`), at that workspace's own address.

- **Default storage.** Used by every workspace that has not chosen for itself. "Platform
  S3" can only be picked once the platform bucket below is set up and has passed its test.
- **Workspaces may choose.** Switch an option off and no workspace can select it. A
  workspace that had chosen it moves to the default, and is told why. The default option
  is always allowed.
- **Platform S3 bucket.** The bucket used by the "Platform S3" option. Type in the
  details and press *Test and save*. Vyron writes a file, reads it back, downloads it
  through a signed link and deletes it. The details are saved only if all four steps
  pass.
- **Local disk.** Shows the folder in use and lets you run the same four-step test on it.
- **Workspaces.** Where each workspace's backups go and who decided. *Pin to* forces one
  workspace onto an option; *Not pinned* gives the choice back.

### As a workspace admin: *Settings → Storage*

- The banner at the top shows where new backups go and why (your choice, the platform
  default, or locked by the platform owner).
- Pick one of the available options. An option that cannot be picked says why.
- **Your own S3 bucket.** Connect it with *Test and save*, as above. Works with Amazon S3
  and S3-compatible services. Leave *Endpoint* empty for Amazon S3.
- **Download links.** How long a download link stays valid.

Keys are encrypted before they are saved and are never shown again. To change other
details and keep the keys, leave both key fields empty.

Switching only affects new backups. Anything stored earlier stays where it is and remains
downloadable.

### Trying S3 locally

`pnpm infra:up` starts an S3-compatible server and creates two buckets. Use these details
in the panel:

| Field | Platform bucket | A workspace's own bucket |
|---|---|---|
| Bucket name | `vyron-platform` | `vyron-tenant-demo` |
| Region | `us-east-1` | `us-east-1` |
| Endpoint | `http://127.0.0.1:9000` | `http://127.0.0.1:9000` |
| Path-style addresses | On | On |
| Access key ID | `vyron_s3_dev` | `vyron_s3_dev` |
| Secret access key | `vyron_s3_dev_secret` | `vyron_s3_dev_secret` |

These keys exist only for the local server and are defined in
[`infra/docker-compose.dev.yml`](../infra/docker-compose.dev.yml). You can browse the
buckets at <http://localhost:9001>.

### A minimal permission set for a real bucket

Give Vyron an access key that can only do what it needs, on one bucket:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject", "s3:AbortMultipartUpload"],
      "Resource": "arn:aws:s3:::YOUR-BUCKET/*"
    },
    {
      "Effect": "Allow",
      "Action": ["s3:ListBucket"],
      "Resource": "arn:aws:s3:::YOUR-BUCKET"
    }
  ]
}
```

## 4. Adding a setting

1. Add an entry to `SETTING_DEFINITIONS` in `shared/src/settings.ts`: its type,
   allowed values, default, and whether workspaces may change it.
2. Read it where it is needed with `core.settings.resolve(tenant, "your.key")`. The value
   comes back already layered, with its source and whether it is locked.
3. Add its name to `activity.settingNames` in both language files, so changes to it read
   well in the activity record. A test fails if you forget.

Validation, storage, layering, pinning, the API and the activity record need no change.

## 5. Starting again locally

```bash
pnpm db:reset
```

This removes every workspace database and its MySQL user, the main database, the
files in local storage and the sign-in attempt counters, then recreates the platform and,
from the settings above, the platform owner's workspace and account. Restart `pnpm dev`
afterwards.

It refuses to run when `NODE_ENV` is `production`, when the database is not on this
machine, or when the storage folder is a drive root, the project folder or a home folder.
