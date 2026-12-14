// Smoke test of the PRODUCTION build:  pnpm test:smoke   (run `pnpm build` first)
//
// The other tests run the TypeScript source. This one starts the built server
// (dist/server.js) the way a real deployment does: plain `node`, NODE_ENV set to
// production, started from an unrelated folder. It then checks the things that
// only go wrong after deploying: the server finds its migrations and the built
// web app, migrations run once and are recorded, caching headers are right, the
// platform owner named in the settings is created once, and a workspace can be
// created at its own address and signed in to.
//
// It uses throwaway databases on the local MySQL (pnpm infra:up) and removes them.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Redis } from "ioredis";
import mysql from "mysql2/promise";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverFile = path.join(here, "dist", "server.js");
const webIndex = path.join(here, "..", "frontend", "dist", "index.html");
if (!existsSync(serverFile) || !existsSync(webIndex)) {
  console.error("Nothing to test yet: run `pnpm build` first.");
  process.exit(1);
}

const id = randomBytes(4).toString("hex");
const base = new URL(process.env.DATABASE_URL ?? "mysql://root:vyron_dev_root@127.0.0.1:3310/vyron_platform");
const platformDb = `vyron_smoke_${id}`;
const tenantPrefix = `vyronsmoke_${id}_`;
const databaseUrl = new URL(base);
databaseUrl.pathname = `/${platformDb}`;

const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

const port = await freePort();
// The installation "lives" at http://localhost:<port>, so a workspace's address
// is http://<name>.localhost:<port>. Requests are sent to 127.0.0.1 and say
// which workspace they are for, as the web app does, so that the test does not
// depend on this machine resolving *.localhost names.
const appUrl = `http://localhost:${port}`;
const server = `http://127.0.0.1:${port}`;
const slug = `smoke-${id}`;
const workspaceOrigin = `http://${slug}.localhost:${port}`;
// Who runs this installation, named in the server's settings as a deployment
// names them. `slug` is their workspace; `otherSlug` is one a visitor creates.
const owner = { email: `owner-${id}@example.com`, password: randomBytes(18).toString("base64url") };
const otherSlug = `other-${id}`;
const storageDir = await mkdtemp(path.join(os.tmpdir(), "vyron-smoke-"));

// Rate-limit counters go to Redis database 15, which is reserved for this test,
// so repeated runs neither trip the sign-up limit nor touch a developer's own
// counters in database 0. It is emptied first, but only on a local Redis.
const redisUrl = new URL(process.env.REDIS_URL ?? "redis://127.0.0.1:6380");
redisUrl.pathname = "/15";
if (["127.0.0.1", "localhost"].includes(redisUrl.hostname)) {
  const redis = new Redis(redisUrl.toString(), { maxRetriesPerRequest: 1, retryStrategy: () => null });
  redis.on("error", () => {});
  await redis.flushdb().catch(() => {});
  redis.disconnect();
}

const env = {
  ...process.env,
  NODE_ENV: "production",
  API_PORT: String(port),
  API_URL: appUrl,
  APP_URL: appUrl,
  DATABASE_URL: databaseUrl.toString(),
  TENANT_DB_PREFIX: tenantPrefix,
  REDIS_URL: redisUrl.toString(),
  MASTER_KEY: randomBytes(48).toString("base64url"),
  SIGNING_KEY: randomBytes(48).toString("base64url"),
  STORAGE_LOCAL_DIR: storageDir,
  PLATFORM_WORKSPACE: slug,
  PLATFORM_WORKSPACE_NAME: "Smoke",
  PLATFORM_OWNER_EMAIL: owner.email,
  PLATFORM_OWNER_PASSWORD: owner.password,
  MAIL_DRIVER: "console",
  LOG_LEVEL: "warn",
  PASSWORD_HASH_COST: "12",
};

let child = null;
const start = async () => {
  // Started from the temp folder on purpose: nothing may depend on the working directory.
  child = spawn(process.execPath, [serverFile], {
    cwd: os.tmpdir(),
    env,
    stdio: ["ignore", "inherit", "inherit"],
  });
  let exited = null;
  child.once("exit", (code) => (exited = code));
  for (let attempt = 0; attempt < 120; attempt++) {
    if (exited !== null) throw new Error(`The server exited with code ${exited} while starting`);
    try {
      if ((await fetch(`${server}/readyz`)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("The server did not become ready within 30 seconds");
};
const stop = async () => {
  if (!child || child.exitCode !== null) return;
  const gone = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  await gone;
};

/** An API call the way the web app makes one: it names the workspace and comes from its address. */
const api = (apiPath, { method = "GET", body, cookie, workspace = slug, origin = workspaceOrigin } = {}) =>
  fetch(`${server}/api/v1${apiPath}`, {
    method,
    headers: {
      ...(workspace ? { "X-Tenant": workspace } : {}),
      ...(method === "GET" ? {} : { Origin: origin, "Content-Type": "application/json" }),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

/** A request that carries no workspace header, sent to a workspace's own address, like a plain link. */
const statusAtAddress = (requestPath, host, cookie) =>
  new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: requestPath,
        headers: { Host: host, ...(cookie ? { Cookie: cookie } : {}) },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      },
    );
    req.on("error", reject);
    req.end();
  });

const admin = await mysql.createConnection({
  host: base.hostname,
  port: Number(base.port || 3306),
  user: decodeURIComponent(base.username),
  password: decodeURIComponent(base.password),
});
const rows = async (sql, params = []) => (await admin.query(sql, params))[0];
const tablesOf = async (database) =>
  (
    await rows(
      "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME",
      [database],
    )
  ).map((row) => row.name);

const checks = [];
const check = async (name, run) => {
  await run();
  checks.push(name);
  console.log(`  ok  ${name}`);
};

let failed = false;
try {
  console.log(`Starting the production build on ${server} (database ${platformDb})`);
  await start();

  await check("starts in production mode and reports ready", async () => {
    assert.equal((await fetch(`${server}/healthz`)).status, 200);
  });

  await check("applied and recorded the platform migrations at start-up", async () => {
    const applied = await rows(`SELECT name FROM \`${platformDb}\`.schema_migrations ORDER BY name`);
    assert.ok(applied.length >= 1, "no migrations recorded");
    assert.equal(applied[0].name, "0000_initial");
    // The platform database lists workspaces and holds the platform's own rules. No accounts.
    const tables = await tablesOf(platformDb);
    for (const table of ["tenants", "tenant_connections", "platform_settings"]) {
      assert.ok(tables.includes(table), `missing ${table}`);
    }
    for (const table of ["users", "sessions"]) assert.ok(!tables.includes(table), `unexpected ${table}`);
  });

  let assetPath = "";
  await check("serves the built web app, never cached, for any page address", async () => {
    for (const page of ["/", "/login", "/settings/storage"]) {
      const res = await fetch(`${server}${page}`);
      assert.equal(res.status, 200, page);
      assert.match(res.headers.get("content-type") ?? "", /text\/html/, page);
      assert.equal(res.headers.get("cache-control"), "no-cache", page);
      const html = await res.text();
      assert.match(html, /<div id="root">/);
      assetPath = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1] ?? assetPath;
    }
    assert.ok(assetPath, "the page does not reference a script under /assets");
    // A workspace's own address serves the same app.
    assert.equal(await statusAtAddress("/", `${slug}.localhost:${port}`), 200);
  });

  await check("serves hashed assets as cacheable for ever, and a missing asset as 404", async () => {
    const asset = await fetch(`${server}${assetPath}`);
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get("cache-control") ?? "", /immutable/);
    const missing = await fetch(`${server}/assets/not-there.js`);
    assert.equal(missing.status, 404);
    assert.doesNotMatch(await missing.text(), /<div id="root">/);
  });

  await check("sends the security headers", async () => {
    const res = await fetch(`${server}/`);
    const csp = res.headers.get("content-security-policy") ?? "";
    assert.match(csp, /default-src 'self'/);
    assert.doesNotMatch(csp, /googleapis|gstatic/);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-powered-by"), null);
  });

  await check("tells the web app where it lives, and that it has its owner", async () => {
    const site = await (await api("/site", { workspace: null })).json();
    assert.deepEqual(site, { baseUrl: appUrl, ready: true, signupOpen: true });
    assert.deepEqual(await (await api("/workspace", { workspace: otherSlug })).json(), {
      slug: otherSlug,
      workspace: null,
    });
    assert.equal((await api("/workspace", { workspace: null })).status, 400);
  });

  const tenants = () =>
    rows(
      `SELECT t.slug, t.name, t.is_platform, t.schema_version, c.db_name, c.db_user
       FROM \`${platformDb}\`.tenants t
       JOIN \`${platformDb}\`.tenant_connections c ON c.tenant_id = t.id
       ORDER BY t.created_at, t.id`,
    );

  let cookie = "";
  let connection = null;
  await check(
    "created the platform owner from its settings, in a workspace with a database named after it",
    async () => {
      const all = await tenants();
      assert.equal(all.length, 1);
      [connection] = all;
      assert.equal(connection.slug, slug);
      assert.equal(connection.name, "Smoke");
      assert.equal(connection.is_platform, 1);
      assert.equal(connection.schema_version, "0000_initial");
      assert.equal(connection.db_name, `${tenantPrefix}smoke_${id}`);

      const applied = await rows(`SELECT name FROM \`${connection.db_name}\`.schema_migrations`);
      assert.deepEqual(
        applied.map((row) => row.name),
        ["0000_initial"],
      );
      // The owner is a row in that workspace's own database...
      const people = await rows(`SELECT email, role FROM \`${connection.db_name}\`.users`);
      assert.deepEqual(people, [{ email: owner.email, role: "owner" }]);
      // ...and appears nowhere in the platform database.
      for (const table of await tablesOf(platformDb)) {
        const contents = JSON.stringify(await rows(`SELECT * FROM \`${platformDb}\`.\`${table}\``));
        assert.ok(!contents.includes(owner.email), `the platform table ${table} mentions the owner`);
      }

      // They sign in at their workspace's address with the password from the settings.
      const res = await api("/auth/login", { method: "POST", body: owner });
      const body = await res.text();
      assert.equal(res.status, 200, body);
      assert.equal(JSON.parse(body).user.isPlatformAdmin, true, "the seeded owner should run the platform");
      const setCookie = res.headers.get("set-cookie") ?? "";
      cookie = setCookie.split(";")[0];
      assert.match(cookie, /^vyron_session=/);
      assert.doesNotMatch(setCookie, /Domain=/i, "the cookie must belong to this workspace's address only");
    },
  );

  await check(
    "lets a visitor create a workspace at a free address, which does not run the platform",
    async () => {
      const res = await api("/auth/signup", {
        method: "POST",
        workspace: otherSlug,
        origin: `http://${otherSlug}.localhost:${port}`,
        body: {
          name: "Smoke Test",
          workspaceName: "Other",
          email: `visitor-${id}@example.com`,
          password: randomBytes(18).toString("base64url"),
        },
      });
      const body = await res.text();
      assert.equal(res.status, 201, body);
      const session = JSON.parse(body);
      assert.equal(session.tenant.slug, otherSlug);
      assert.equal(session.user.isPlatformAdmin, false);
      assert.deepEqual(
        (await tenants()).map((tenant) => [tenant.slug, tenant.is_platform]),
        [
          [slug, 1],
          [otherSlug, null],
        ],
      );
      // Nobody can take the address that is already the platform's.
      const taken = await api("/auth/signup", {
        method: "POST",
        body: { name: "X", workspaceName: "Mine", email: "x@example.com", password: "long-enough-password" },
      });
      assert.equal(taken.status, 409);
    },
  );

  await check(
    "the session works in its own workspace only, and a request from another site is refused",
    async () => {
      assert.equal((await api("/auth/me", { cookie })).status, 200);
      // A plain link carries no header: the address it is sent to names the workspace.
      assert.equal(await statusAtAddress("/api/v1/auth/me", `${slug}.localhost:${port}`, cookie), 200);
      assert.equal(await statusAtAddress("/api/v1/auth/me", `localhost:${port}`, cookie), 401);
      // The same cookie means nothing to another workspace.
      assert.equal((await api("/auth/me", { cookie, workspace: otherSlug })).status, 401);
      // A header that contradicts the address is refused.
      const mixed = await fetch(`${server}/api/v1/auth/me`, {
        headers: { "X-Tenant": otherSlug, "X-Forwarded-Host": `${slug}.localhost:${port}`, Cookie: cookie },
      });
      assert.equal(mixed.status, 400);

      for (const origin of ["https://evil.example", appUrl, `http://${otherSlug}.localhost:${port}`]) {
        const forged = await api("/auth/logout", { method: "POST", cookie, origin });
        assert.equal(forged.status, 403, origin);
      }
      assert.equal((await api("/auth/me", { cookie })).status, 200);
    },
  );

  await check("restarting applies no migration twice and creates no second owner", async () => {
    await stop();
    await start();
    const platform = await rows(`SELECT COUNT(*) AS n FROM \`${platformDb}\`.schema_migrations`);
    const inTenant = await rows(`SELECT COUNT(*) AS n FROM \`${connection.db_name}\`.schema_migrations`);
    assert.equal(Number(platform[0].n), 1);
    assert.equal(Number(inTenant[0].n), 1);
    assert.deepEqual(
      (await tenants()).map((tenant) => [tenant.slug, tenant.is_platform]),
      [
        [slug, 1],
        [otherSlug, null],
      ],
    );
    const people = await rows(`SELECT COUNT(*) AS n FROM \`${connection.db_name}\`.users`);
    assert.equal(Number(people[0].n), 1);
    // The session survived the restart: it lives in the database, not in memory.
    assert.equal((await api("/auth/me", { cookie })).status, 200);
  });

  console.log(`\nProduction build: ${checks.length} checks passed.`);
} catch (err) {
  failed = true;
  console.error(`\nSmoke test FAILED after ${checks.length} passing checks:\n`, err);
} finally {
  await stop();
  // Remove everything this run created.
  try {
    const connections = await rows(`SELECT db_name, db_user FROM \`${platformDb}\`.tenant_connections`).catch(
      () => [],
    );
    for (const { db_name, db_user } of connections) {
      await admin.query(`DROP DATABASE IF EXISTS \`${db_name}\``);
      await admin.query("DROP USER IF EXISTS ?@'%'", [db_user]);
    }
    await admin.query(`DROP DATABASE IF EXISTS \`${platformDb}\``);
  } finally {
    await admin.end();
    await rm(storageDir, { recursive: true, force: true });
  }
}
process.exit(failed ? 1 : 0);
