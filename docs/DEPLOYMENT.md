# Deploying Vyron

Vyron is developed and tested locally first. This guide describes how it is built and run
in production, and what is checked on every change so that deploying holds no surprises.
It does not yet cover a specific cloud setup; that comes with the deploy phase of the
[plan](PRODUCT_PLAN.md).

## What runs in production

| Piece | What it is | How many |
|---|---|---|
| **Vyron server** | One Node.js process: the API, which also serves the built website | One or more, behind a load balancer |
| **MySQL 8.4** | The main database and one database per workspace ([DATABASE.md](DATABASE.md)) | One server |
| **Redis or Valkey** | Sign-in attempt counters (job queues from milestone 2) | One |
| **S3 bucket** | Only if you offer the "Platform S3" storage option | Optional |

The server keeps nothing in memory that matters: sessions are in MySQL and counters are in
Redis. Any instance can answer any request, and instances can be added or replaced freely.

## Addresses: one for the installation, one for each workspace

`APP_URL` is the address people open first, the **front page**. Every workspace then
lives at its own address in front of it:

| `APP_URL` | The front page | A workspace called `acme` |
|---|---|---|
| `https://vyrondb.dev` | `https://vyrondb.dev` | `https://acme.vyrondb.dev` |
| `https://backups.example.com` | `https://backups.example.com` | `https://acme.backups.example.com` |
| `http://localhost:5173` (development) | `http://localhost:5173` | `http://acme.localhost:5173` |

One server answers all of them. That needs three things from the network in front of it:

1. **A wildcard DNS record.** Point both `vyrondb.dev` and `*.vyrondb.dev` at the server (or
   its load balancer). Without the wildcard, a new workspace's address does not resolve.
2. **A wildcard certificate.** The certificate must cover `vyrondb.dev` and `*.vyrondb.dev`.
   AWS Certificate Manager and Let's Encrypt (with the DNS challenge) both issue these.
3. **The host name passed through.** The proxy or load balancer must hand the server the
   host name the visitor asked for. Load balancers do this by themselves. nginx does not:
   add `proxy_set_header Host $host;`. The web app also names the workspace on every
   API call, so the app itself works either way, but plain links such as the activity
   export are recognised by the host name alone.

`APP_URL` **must be a host name, not an IP address**, because an IP address cannot have
`acme.` put in front of it. The server refuses to start otherwise and says why.

**A server with no domain name yet.** To try Vyron on a server before buying a domain, a
wildcard DNS service gives any IP address a name with working sub-names. With the address
`203.0.113.10`, set `APP_URL=http://203-0-113-10.sslip.io`; workspaces are then at
`http://acme.203-0-113-10.sslip.io`. Use this for trying things out only: it depends on a
service you do not control and has no HTTPS.

**On your own machine** nothing needs setting up: browsers send every `*.localhost`
name to the machine itself.

Workspace addresses are 3 to 30 characters: lower-case letters, digits and single
hyphens. A few names (`www`, `api`, `admin` and similar) are reserved and are never
workspaces, so you are free to use them for other things.

## Build

```bash
pnpm install --frozen-lockfile
```

```bash
pnpm build
```

This produces two things:

- `frontend/dist/`: the website as static files.
- `backend/dist/server.js`: the server as plain JavaScript. It needs only `node` and the
  packages listed under `dependencies` in `backend/package.json`. No TypeScript tooling
  is needed on the server.

## Run

```bash
pnpm start
```

or directly: `node backend/dist/server.js`. It can be started from any folder: the server
finds its migrations and the website from its own location, not from the working
directory.

### With Docker

The [`Dockerfile`](../Dockerfile) builds one image that runs the server and serves the
website.

```bash
docker build -t vyron .
```

```bash
docker run --env-file .env.production -p 4000:4000 -v vyron-storage:/app/data/storage vyron
```

The volume matters only if you use the "local disk" storage option: it is where those
backups are kept.

## Settings the server needs

Set these as environment variables. [CONFIGURATION.md](CONFIGURATION.md) has the full
list; these are the ones production cannot do without.

| Variable | Notes |
|---|---|
| `NODE_ENV` | `production` |
| `APP_URL` | The front page's address, for example `https://vyrondb.dev`. A host name, with nothing after it. See *Addresses* above |
| `API_URL` | The same address when one server serves both |
| `DATABASE_URL` | A MySQL user that may create databases and users |
| `REDIS_URL` | |
| `MASTER_KEY` | 32 characters or more. **Back it up separately from the database.** Without it no stored secret can be read |
| `SIGNING_KEY` | 32 characters or more |
| `PLATFORM_WORKSPACE` | The address of your own workspace, the one that runs the platform. For example `acme` |
| `PLATFORM_OWNER_EMAIL` | Your sign-in email |
| `PLATFORM_OWNER_PASSWORD` | Your first password, 10 characters or more. Not the example from `.env.example`: the server refuses that one anywhere but `localhost` |
| `MAIL_DRIVER`, `SMTP_*`, `MAIL_FROM` | To send email |

The server refuses to start in production without `MASTER_KEY` and `SIGNING_KEY`.

Without the three `PLATFORM_` settings the server starts, but creates no owner: the
website says Vyron is not set up yet, and nobody can use it.

## What happens at start-up

1. The settings are checked. A missing or malformed one stops the server with a message
   naming it.
2. Migrations that have not run are applied: first to the main database, then to every
   workspace database that is behind. Each database is locked while this happens, so
   several servers starting together do the work once.
3. If the installation has no owner yet, the workspace and account named by the
   `PLATFORM_` settings are created. If it has one, nothing happens: this step does its
   work once per database, not once per deploy.
4. The server starts listening.

Load balancers should use:

- `/healthz`: the process is up.
- `/readyz`: the process can reach the database. Send traffic only when this answers 200.

## Before going live

- [ ] **A wildcard DNS record and a wildcard certificate** for `APP_URL`'s host name, so
      that every workspace's address works (see *Addresses* above).
- [ ] **The proxy passes the visitor's host name through** to the server.
- [ ] **HTTPS in front.** With an `https://` `APP_URL` the sign-in cookie is marked
      secure, and browsers are told to use HTTPS only.
- [ ] **Name the platform owner** with the three `PLATFORM_` settings, using a password
      of your own. After the first start, sign in at your workspace's address and change
      the password from *Profile*. The settings are not read again once the owner
      exists, so you may then remove them.
- [ ] **Exactly one proxy or load balancer in front of the server.** Vyron reads the
      visitor's address from the header that proxy adds, and uses it for rate limiting.
      If your setup has a different number of proxies, set `TRUST_PROXY_HOPS` to it
      (`0` if the server is reached directly).
- [ ] **`ALLOW_PRIVATE_NETWORK_TARGETS` left off** on a shared deployment, so nobody can
      point the server at addresses inside your own network.
- [ ] **Backups of the main database**, and `MASTER_KEY` stored somewhere else.
- [ ] **A MySQL user for `DATABASE_URL` that is not `root`.**

## Releasing a new version

1. Build the new version.
2. Start it alongside the old one, or replace instances one at a time. The first new
   instance applies any new migrations.
3. An older instance keeps working against the newer database, which is what makes
   replacing them one at a time safe. For that reason a column is removed in two
   releases: stop using it first, drop it in the next.

The website's files have a fingerprint of their content in their names and are cached
for a year; the page that refers to them is never cached. So a visitor always gets
matching files, immediately after a release.

## How this is kept working

Deploying is where differences between "works on my machine" and production show up, so
the production build has its own test.

```bash
pnpm build
```

```bash
pnpm test:smoke
```

It starts the built server the way a deployment does (plain `node`, production mode,
from an unrelated folder) against throwaway databases, and checks that:

- it starts and reports ready;
- migrations were applied and recorded;
- the website is served for any page address and is never cached, while its files are;
- a missing file is a 404, not the website's HTML;
- the security headers are present;
- the main database holds no accounts;
- the platform owner named in the settings was created, in a workspace with a database
  named after it, and can sign in;
- a visitor can create a workspace at a free address, and it does not run the platform;
- the sign-in cookie works in its own workspace only, a workspace is recognised by the
  host name alone, and a request from another site (another workspace's address
  included) is refused;
- restarting applies no migration twice and creates no second owner, and the sign-in
  survives the restart.

CI runs this on every change, and also builds the Docker image and checks that it starts.
