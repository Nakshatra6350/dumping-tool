import { SYSTEM_ACTOR } from "../audit/service";
import { randomToken } from "../crypto/tokens";
import { tenants } from "../db/platform/schema";
import { newId } from "../ids";
import { DEV_S3 } from "../testing/devS3";
import { TEST_APP_URL, createTestCore, devS3Input, type TestCore } from "../testing/harness";
import {
  TENANT_HEADER,
  workspaceUrl,
  type PlatformStorageView,
  type SessionView,
  type TenantStorageView,
} from "@vyron/shared";
import { eq } from "drizzle-orm";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app";

type Browser = ReturnType<typeof request.agent>;

let t: TestCore;
let app: Express;

// Three people, each in a workspace of their own: the platform owner (named in
// the server's settings, so created when it starts), another workspace's
// owner, and a viewer.
let owner: Browser;
let ravi: Browser;
let viewer: Browser;
let ownerSession: SessionView;
let raviSession: SessionView;
let ownerCookie: string;
let raviCookie: string;

const PASSWORD = "correct-horse-battery";

/**
 * A browser open on a workspace's address. Like the web app, it names the
 * workspace on every call, and its requests come from that address.
 */
const browserAt = (slug: string): Browser =>
  request.agent(app).set(TENANT_HEADER, slug).set("Origin", workspaceUrl(TEST_APP_URL, slug));

const signup = async (browser: Browser, email: string, workspaceName: string) =>
  browser
    .post("/api/v1/auth/signup")
    .send({ name: email.split("@")[0], email, password: PASSWORD, workspaceName });

const cookieOf = (res: { headers: Record<string, unknown> }): string =>
  String(res.headers["set-cookie"]).split(";")[0]!;

beforeAll(async () => {
  t = await createTestCore({
    platformOwner: {
      workspace: "acme",
      workspaceName: "Acme",
      ownerName: "owner",
      email: "owner@acme.com",
      password: PASSWORD,
    },
  });
  app = createApp(t.core, { rateLimits: false });
  owner = browserAt("acme");
  ravi = browserAt("globex");
  viewer = browserAt("initech");
});

afterAll(async () => {
  await t.cleanup();
});

describe("health", () => {
  it("answers liveness and readiness checks without a session", async () => {
    expect((await request(app).get("/healthz")).body).toEqual({ ok: true });
    expect((await request(app).get("/readyz")).status).toBe(200);
  });

  it("sends security headers and a request id", async () => {
    const res = await request(app).get("/healthz");
    expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  it("answers an address that cannot be decoded as the caller's mistake, not a server fault", async () => {
    const res = await request(app).get("/api/v1/storage/local/%E0%A4%A");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("bad_request");
  });
});

describe("which workspace a call is for", () => {
  it("tells anyone where the installation lives and whether a workspace can be created", async () => {
    const res = await request(app).get("/api/v1/site");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ baseUrl: TEST_APP_URL, ready: true, signupOpen: true });
  });

  it("says an installation is not set up until it has its owner, and lets nobody claim it", async () => {
    const empty = await createTestCore();
    try {
      const closed = createApp(empty.core, { rateLimits: false });
      expect((await request(closed).get("/api/v1/site")).body).toEqual({
        baseUrl: TEST_APP_URL,
        ready: false,
        signupOpen: false,
      });
      const res = await request(closed)
        .post("/api/v1/auth/signup")
        .set(TENANT_HEADER, "early-bird")
        .set("Origin", workspaceUrl(TEST_APP_URL, "early-bird"))
        .send({ name: "Early", email: "early@bird.test", password: PASSWORD, workspaceName: "Mine" });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("setup_required");
      expect(res.headers["set-cookie"]).toBeUndefined();
      expect(await empty.core.tenants.list()).toEqual([]);
    } finally {
      await empty.cleanup();
    }
  });

  it("has to be told, for anything that happens inside a workspace", async () => {
    for (const res of [
      await request(app).get("/api/v1/workspace"),
      await request(app).post("/api/v1/auth/login").send({ email: "a@b.co", password: PASSWORD }),
      await request(app)
        .post("/api/v1/auth/signup")
        .send({ name: "A", email: "a@b.co", password: PASSWORD, workspaceName: "Acme" }),
    ]) {
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("workspace_required");
    }
  });

  it("refuses a workspace header that is not an address", async () => {
    for (const value of ["Not An Address", "a", "www", "acme/../globex", "x".repeat(64)]) {
      const res = await request(app).get("/api/v1/workspace").set(TENANT_HEADER, value);
      expect(res.status, value).toBe(400);
      expect(res.body.error.code, value).toBe("invalid_workspace");
    }
  });

  it("says so when there is no workspace at an address", async () => {
    const nobody = browserAt("nobody");
    // Asking what is at an address is always answered: "nothing" is a normal answer.
    const lookup = await nobody.get("/api/v1/workspace");
    expect(lookup.status).toBe(200);
    expect(lookup.body).toEqual({ slug: "nobody", workspace: null });
    // Doing something in a workspace that is not there is an error.
    const login = await nobody.post("/api/v1/auth/login").send({ email: "a@b.co", password: PASSWORD });
    expect(login.status).toBe(404);
    expect(login.body.error.code).toBe("workspace_not_found");
  });
});

describe("authentication", () => {
  it("explains validation problems field by field", async () => {
    const res = await browserAt("newco")
      .post("/api/v1/auth/signup")
      .send({ name: "", email: "nope", password: "short", workspaceName: "A" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_failed");
    expect(Object.keys(res.body.error.fields).sort()).toEqual(["email", "name", "password", "workspaceName"]);
    // Nothing was created by the attempt.
    expect((await browserAt("newco").get("/api/v1/workspace")).body.workspace).toBeNull();
  });

  it("signs the platform owner in at their workspace's address, with an HttpOnly session cookie", async () => {
    const res = await owner.post("/api/v1/auth/login").send({ email: "owner@acme.com", password: PASSWORD });
    expect(res.status).toBe(200);
    ownerSession = res.body;
    ownerCookie = cookieOf(res);
    expect(ownerSession).toMatchObject({
      role: "owner",
      user: { email: "owner@acme.com", isPlatformAdmin: true },
      tenant: { slug: "acme", name: "Acme", status: "active" },
    });
    expect(ownerSession.permissions).toContain("storage.manage");
    expect(JSON.stringify(res.body)).not.toMatch(/password|dbPassword|dataKey|dbName|dbUser/i);

    const cookie = String(res.headers["set-cookie"]);
    expect(cookie).toMatch(/vyron_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    // Tied to this workspace's address only: no Domain that would share it with other workspaces.
    expect(cookie).not.toMatch(/Domain=/i);

    expect((await owner.get("/api/v1/auth/me")).body.user.email).toBe("owner@acme.com");
    expect((await owner.get("/api/v1/workspace")).body).toEqual({
      slug: "acme",
      workspace: { slug: "acme", name: "Acme", settingUp: false },
    });
  });

  it("refuses to create a workspace at an address that is taken", async () => {
    const res = await signup(browserAt("acme"), "intruder@example.com", "Another Acme");
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("workspace_exists");
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("rejects every workspace and platform route without a session", async () => {
    const paths = [
      "/api/v1/storage",
      "/api/v1/settings",
      "/api/v1/audit",
      "/api/v1/auth/me",
      "/api/v1/platform/storage",
    ];
    // Whether the caller names a workspace, a workspace that does not exist, or none at all.
    for (const stranger of [browserAt("acme"), browserAt("nobody"), request(app)]) {
      for (const path of paths) {
        const res = await stranger.get(path);
        expect(res.status, path).toBe(401);
        expect(res.body.error.code).toBe("unauthorized");
      }
    }
  });

  it("recognises the workspace from the address a request was sent to, when it carries no header", async () => {
    // A plain link, such as a download, cannot add a header.
    const lookup = await request(app).get("/api/v1/workspace").set("Host", "acme.localhost:5173");
    expect(lookup.body).toMatchObject({ slug: "acme", workspace: { name: "Acme" } });
    const me = await request(app)
      .get("/api/v1/auth/me")
      .set("Host", "acme.localhost:5173")
      .set("Cookie", ownerCookie);
    expect(me.body.user.email).toBe("owner@acme.com");

    // The front page's own address names no workspace.
    expect((await request(app).get("/api/v1/workspace").set("Host", "localhost:5173")).status).toBe(400);

    // A header that contradicts the address is refused outright.
    const mismatch = await request(app)
      .get("/api/v1/auth/me")
      .set("Host", "acme.localhost:5173")
      .set(TENANT_HEADER, "globex")
      .set("Cookie", ownerCookie);
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.error.code).toBe("workspace_mismatch");
  });

  it("refuses state-changing requests that come from another website (CSRF)", async () => {
    for (const origin of [
      "https://evil.example",
      // Another workspace's address is another website too, and so is the front page.
      workspaceUrl(TEST_APP_URL, "globex"),
      TEST_APP_URL,
      "http://acme.localhost.evil.example",
    ]) {
      const res = await owner.put("/api/v1/storage/mode").set("Origin", origin).send({ mode: "local" });
      expect(res.status, origin).toBe(403);
      expect(res.body.error.code).toBe("bad_origin");
    }
    const genuine = await owner.put("/api/v1/storage/mode").send({ mode: "local" });
    expect(genuine.status).toBe(200);
  });

  it("creates a workspace at a free address, signed in, and then logs in with the right password only", async () => {
    const created = await signup(ravi, "ravi@globex.com", "Globex");
    expect(created.status).toBe(201);
    expect(String(created.headers["set-cookie"])).toMatch(/vyron_session=.*HttpOnly/i);
    raviSession = created.body;
    raviCookie = cookieOf(created);
    // Creating a workspace makes someone its owner, never the platform's.
    expect(raviSession).toMatchObject({ role: "owner", user: { isPlatformAdmin: false } });
    expect(raviSession.tenant.slug).toBe("globex");
    expect((await ravi.get("/api/v1/auth/me")).body.user.email).toBe("ravi@globex.com");

    const wrong = await browserAt("globex")
      .post("/api/v1/auth/login")
      .send({ email: "ravi@globex.com", password: "wrong-wrong-wrong" });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe("invalid_credentials");
    expect(wrong.headers["set-cookie"]).toBeUndefined();

    const fresh = browserAt("globex");
    expect(
      (await fresh.post("/api/v1/auth/login").send({ email: "ravi@globex.com", password: PASSWORD })).status,
    ).toBe(200);
    expect((await fresh.get("/api/v1/auth/me")).body.tenant.name).toBe("Globex");
    expect((await fresh.post("/api/v1/auth/logout").send({})).status).toBe(200);
    expect((await fresh.get("/api/v1/auth/me")).status).toBe(401);
  });

  it("keeps each workspace's accounts and sessions to itself", async () => {
    // An account exists only in its own workspace...
    const elsewhere = await browserAt("globex")
      .post("/api/v1/auth/login")
      .send({ email: "owner@acme.com", password: PASSWORD });
    expect(elsewhere.status).toBe(401);
    expect(elsewhere.body.error.code).toBe("invalid_credentials");

    // ...and a session cookie from one workspace is worth nothing in another.
    for (const path of ["/api/v1/auth/me", "/api/v1/storage", "/api/v1/audit", "/api/v1/platform/storage"]) {
      const res = await request(app).get(path).set(TENANT_HEADER, "globex").set("Cookie", ownerCookie);
      expect(res.status, path).toBe(401);
    }
    const write = await request(app)
      .put("/api/v1/storage/mode")
      .set(TENANT_HEADER, "globex")
      .set("Origin", workspaceUrl(TEST_APP_URL, "globex"))
      .set("Cookie", ownerCookie)
      .send({ mode: "local" });
    expect(write.status).toBe(401);
  });

  it("updates the profile language and timezone", async () => {
    const res = await ravi
      .put("/api/v1/auth/profile")
      .send({ name: "Ravi Kumar", locale: "hi", timezone: "Asia/Kolkata" });
    expect(res.body.user).toMatchObject({ name: "Ravi Kumar", locale: "hi", timezone: "Asia/Kolkata" });
    expect(
      (await ravi.put("/api/v1/auth/profile").send({ name: "R", locale: "xx", timezone: "Nowhere/Land" }))
        .status,
    ).toBe(400);
  });

  it("shows a workspace that is still being created as such, and lets nobody in yet", async () => {
    const id = newId();
    const now = new Date();
    await t.core.platform.db
      .insert(tenants)
      .values({ id, slug: "half-made", name: "Half Made", createdAt: now, updatedAt: now });
    try {
      const pending = browserAt("half-made");
      expect((await pending.get("/api/v1/workspace")).body.workspace).toEqual({
        slug: "half-made",
        name: "Half Made",
        settingUp: true,
      });
      const login = await pending.post("/api/v1/auth/login").send({ email: "a@b.co", password: PASSWORD });
      expect(login.status).toBe(404);
      expect((await signup(pending, "a@b.co", "Half Made")).body.error.code).toBe("workspace_exists");
    } finally {
      await t.core.platform.db.delete(tenants).where(eq(tenants.id, id));
    }
  });
});

describe("workspace storage", () => {
  it("starts on local disk, with the workspace's own bucket not yet connected", async () => {
    const view: TenantStorageView = (await owner.get("/api/v1/storage")).body;
    expect(view.effective).toEqual({ mode: "local", source: "tenant", locked: false });
    expect(view.options.find((o) => o.mode === "own_s3")).toMatchObject({
      ready: false,
      reason: "own_s3_not_configured",
    });
    expect(view.ownS3).toBeNull();
  });

  it("refuses bucket details that do not work, and says which step failed", async () => {
    const res = await owner
      .put("/api/v1/storage/own-s3")
      .send(devS3Input(DEV_S3.tenantBucket, { secretAccessKey: "not-the-real-secret" }));
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("storage_check_failed");
    expect(res.body.error.details.steps[0]).toMatchObject({ step: "write", ok: false });
    expect((await owner.get("/api/v1/storage")).body.ownS3).toBeNull();
  });

  it("saves working bucket details and never returns the keys", async () => {
    const res = await owner
      .put("/api/v1/storage/own-s3")
      .send(devS3Input(DEV_S3.tenantBucket, { prefix: `api-test-${randomToken(4)}` }));
    expect(res.status).toBe(200);
    expect(res.body.check.ok).toBe(true);
    expect(res.body.target).toMatchObject({ bucket: DEV_S3.tenantBucket, lastCheckOk: true });
    expect(JSON.stringify(res.body)).not.toContain(DEV_S3.secretAccessKey);
    expect(res.body.storage.options.find((o: { mode: string }) => o.mode === "own_s3").ready).toBe(true);
  });

  it("switches the workspace to its own bucket, and re-tests it on demand", async () => {
    const res = await owner.put("/api/v1/storage/mode").send({ mode: "own_s3" });
    expect(res.body.effective).toEqual({ mode: "own_s3", source: "tenant", locked: false });
    const check = await owner.post("/api/v1/storage/own-s3/check").send({});
    expect(check.body.check.ok).toBe(true);
    expect((await owner.put("/api/v1/storage/mode").send({ mode: "tape" })).status).toBe(400);
  });

  it("keeps each workspace's storage private from other workspaces", async () => {
    const view: TenantStorageView = (await ravi.get("/api/v1/storage")).body;
    expect(view.ownS3).toBeNull();
    expect(view.effective.mode).toBe("local");
    expect((await ravi.put("/api/v1/storage/mode").send({ mode: "own_s3" })).body.error.code).toBe(
      "storage_not_ready",
    );
  });

  it("lets a workspace change its download-link lifetime within limits", async () => {
    const ok = await owner.put("/api/v1/settings/storage.download_url_ttl_seconds").send({ value: 900 });
    expect(ok.body).toMatchObject({ value: 900, source: "tenant" });
    expect((await owner.get("/api/v1/storage")).body.downloadUrlTtlSeconds).toBe(900);
    expect(
      (await owner.put("/api/v1/settings/storage.download_url_ttl_seconds").send({ value: 5 })).body.error
        .code,
    ).toBe("invalid_setting");
    expect(
      (await owner.put("/api/v1/settings/storage.allowed_modes").send({ value: ["local"] })).body.error.code,
    ).toBe("setting_not_editable");
    expect((await owner.put("/api/v1/settings/not.a.setting").send({ value: 1 })).body.error.code).toBe(
      "unknown_setting",
    );
    const reset = await owner.delete("/api/v1/settings/storage.download_url_ttl_seconds");
    expect(reset.body).toMatchObject({ value: 300, source: "default" });
  });
});

describe("platform console", () => {
  it("is closed to everyone except the platform owner", async () => {
    // Ravi owns a workspace, but not the one that runs the platform.
    for (const [method, path] of [
      ["get", "/api/v1/platform/storage"],
      ["get", "/api/v1/platform/audit"],
      ["get", "/api/v1/platform/settings"],
    ] as const) {
      const res = await ravi[method](path);
      expect(res.status, path).toBe(403);
      expect(res.body.error.code).toBe("platform_only");
    }
    expect(
      (
        await ravi
          .put("/api/v1/platform/storage/rules")
          .send({ defaultMode: "local", allowedModes: ["local"] })
      ).status,
    ).toBe(403);
    expect(
      (await ravi.put(`/api/v1/platform/tenants/${ownerSession.tenant.id}/storage`).send({ mode: "local" }))
        .status,
    ).toBe(403);
  });

  it("shows every workspace and where its backups go", async () => {
    const view: PlatformStorageView = (await owner.get("/api/v1/platform/storage")).body;
    expect(view.defaultMode).toBe("local");
    expect(view.platformS3).toBeNull();
    expect(view.tenants.map((r) => [r.tenant.slug, r.tenant.name, r.effectiveMode])).toEqual([
      ["acme", "Acme", "own_s3"],
      ["globex", "Globex", "local"],
    ]);
  });

  it("sets up the managed bucket and makes it the default", async () => {
    const early = await owner
      .put("/api/v1/platform/storage/rules")
      .send({ defaultMode: "platform_s3", allowedModes: ["local", "platform_s3", "own_s3"] });
    expect(early.body.error.code).toBe("storage_not_ready");

    const saved = await owner
      .put("/api/v1/platform/storage/s3")
      .send(devS3Input(DEV_S3.platformBucket, { prefix: `api-test-${randomToken(4)}` }));
    expect(saved.status).toBe(200);
    expect(saved.body.check.ok).toBe(true);
    expect(JSON.stringify(saved.body)).not.toContain(DEV_S3.secretAccessKey);

    const rules = await owner
      .put("/api/v1/platform/storage/rules")
      .send({ defaultMode: "platform_s3", allowedModes: ["local", "platform_s3", "own_s3"] });
    expect(rules.body.defaultMode).toBe("platform_s3");

    // Globex never chose, so it follows the new default.
    expect((await ravi.get("/api/v1/storage")).body.effective).toEqual({
      mode: "platform_s3",
      source: "platform_default",
      locked: false,
    });
    expect((await owner.post("/api/v1/platform/storage/local/check").send({})).body.check.ok).toBe(true);
  });

  it("can pin one workspace, which that workspace then cannot override", async () => {
    const pinned = await owner
      .put(`/api/v1/platform/tenants/${raviSession.tenant.id}/storage`)
      .send({ mode: "local" });
    expect(
      pinned.body.tenants.find((r: { tenant: { id: string } }) => r.tenant.id === raviSession.tenant.id),
    ).toMatchObject({ effectiveMode: "local", source: "forced", forcedMode: "local" });

    expect((await ravi.get("/api/v1/storage")).body.effective).toEqual({
      mode: "local",
      source: "forced",
      locked: true,
    });
    expect((await ravi.put("/api/v1/storage/mode").send({ mode: "platform_s3" })).body.error.code).toBe(
      "storage_locked",
    );

    await owner.put(`/api/v1/platform/tenants/${raviSession.tenant.id}/storage`).send({ mode: null });
    expect((await ravi.get("/api/v1/storage")).body.effective.locked).toBe(false);
    expect(
      (await owner.put("/api/v1/platform/tenants/01J0000000000000000000NONE/storage").send({ mode: "local" }))
        .status,
    ).toBe(404);
  });

  it("changes platform-wide settings, with storage rules protected from the generic endpoint", async () => {
    expect(
      (await owner.put("/api/v1/platform/settings/signup.enabled").send({ value: false })).body,
    ).toMatchObject({ value: false, isSet: true });
    expect((await request(app).get("/api/v1/site")).body.signupOpen).toBe(false);
    const blocked = await signup(browserAt("latecomer"), "late@comer.com", "Late");
    expect(blocked.body.error.code).toBe("signup_disabled");
    expect((await browserAt("latecomer").get("/api/v1/workspace")).body.workspace).toBeNull();
    await owner.put("/api/v1/platform/settings/signup.enabled").send({ value: true });
    expect(
      (await owner.put("/api/v1/platform/settings/storage.mode").send({ value: "local" })).body.error.code,
    ).toBe("use_storage_rules");
  });
});

describe("roles", () => {
  it("lets a viewer look but not change anything", async () => {
    const session: SessionView = (await signup(viewer, "viewer@initech.com", "Initech")).body;
    // Demote this member to viewer directly (member management arrives in a later milestone).
    const { pool } = await t.core.tenants.handle(session.tenant);
    await pool.query("UPDATE users SET role = 'viewer' WHERE id = ?", [session.user.id]);

    const me: SessionView = (await viewer.get("/api/v1/auth/me")).body;
    expect(me.role).toBe("viewer");
    expect(me.permissions).not.toContain("storage.manage");

    expect((await viewer.get("/api/v1/storage")).status).toBe(200);
    for (const res of [
      await viewer.put("/api/v1/storage/mode").send({ mode: "local" }),
      await viewer.put("/api/v1/storage/own-s3").send(devS3Input(DEV_S3.tenantBucket)),
      await viewer.put("/api/v1/settings/storage.download_url_ttl_seconds").send({ value: 600 }),
      await viewer.get("/api/v1/audit"),
      await viewer.get("/api/v1/audit/export"),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("forbidden");
    }
  });

  it("only lets an owner of the platform's workspace into the platform console", async () => {
    const { pool } = await t.core.tenants.handle(ownerSession.tenant);
    await pool.query("UPDATE users SET role = 'admin' WHERE id = ?", [ownerSession.user.id]);
    try {
      expect((await owner.get("/api/v1/auth/me")).body.user.isPlatformAdmin).toBe(false);
      expect((await owner.get("/api/v1/platform/storage")).body.error.code).toBe("platform_only");
    } finally {
      await pool.query("UPDATE users SET role = 'owner' WHERE id = ?", [ownerSession.user.id]);
    }
    expect((await owner.get("/api/v1/platform/storage")).status).toBe(200);
  });
});

describe("downloads from local disk", () => {
  it("honours a signed link without a session, and nothing else", async () => {
    const key = `tenants/${ownerSession.tenant.id}/sample.sql.gz`;
    await t.core.storage.local.put(key, Buffer.from("-- local dump --"));
    const url = new URL(
      await t.core.storage.local.signedDownloadUrl(key, { expiresInSeconds: 60, fileName: "sample.sql.gz" }),
    );

    const ok = await request(app).get(url.pathname);
    expect(ok.status).toBe(200);
    expect(ok.headers["content-disposition"]).toBe('attachment; filename="sample.sql.gz"');
    expect(ok.body.toString()).toBe("-- local dump --");

    const expired = new URL(
      await t.core.storage.local.signedDownloadUrl(key, { expiresInSeconds: -1, fileName: "x" }),
    );
    expect((await request(app).get(expired.pathname)).status).toBe(404);
    expect((await request(app).get(url.pathname.slice(0, -4) + "AAAA")).status).toBe(404);
    expect((await request(app).get("/api/v1/storage/local/not-a-token")).status).toBe(404);
  });
});

describe("audit trail", () => {
  it("shows a workspace its own history, verifiable and exportable", async () => {
    const page = (await owner.get("/api/v1/audit?limit=100")).body;
    const actions = page.entries.map((e: { action: string }) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        "workspace.created",
        "auth.signup",
        "storage.target.saved",
        "settings.updated",
        "storage.target.checked",
      ]),
    );
    expect(JSON.stringify(page)).not.toContain(DEV_S3.secretAccessKey);

    expect((await owner.get("/api/v1/audit/verify")).body).toMatchObject({ ok: true, brokenAtSeq: null });

    const csv = await owner.get("/api/v1/audit/export");
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.headers["content-disposition"]).toContain("vyron-audit-acme.csv");
    expect(csv.text.split("\n")[0]).toBe(
      "seq,time_utc,actor_type,actor,action,target_type,target_id,ip,details,hash",
    );
    expect(csv.text).toContain("storage.target.saved");
    // The export is itself recorded.
    expect((await owner.get("/api/v1/audit?action=audit.")).body.entries[0].action).toBe("audit.exported");
  });

  it("exports through a plain link, which names the workspace by its address alone", async () => {
    const csv = await request(app)
      .get("/api/v1/audit/export")
      .set("Host", "globex.localhost:5173")
      .set("Cookie", raviCookie);
    expect(csv.status).toBe(200);
    expect(csv.headers["content-disposition"]).toContain("vyron-audit-globex.csv");
    // The same link with another workspace's cookie gets nothing.
    const stranger = await request(app)
      .get("/api/v1/audit/export")
      .set("Host", "globex.localhost:5173")
      .set("Cookie", ownerCookie);
    expect(stranger.status).toBe(401);
  });

  it("keeps workspaces' histories separate, and shows the platform log only to the owner", async () => {
    const ravisLog = (await ravi.get("/api/v1/audit?limit=100")).body.entries.map(
      (e: { action: string }) => e.action,
    );
    expect(ravisLog).toEqual(
      expect.arrayContaining(["settings.locked_by_platform", "settings.unlocked_by_platform"]),
    );
    expect(ravisLog).not.toContain("storage.target.saved");

    const platformLog = (await owner.get("/api/v1/platform/audit?limit=100")).body.entries as Array<{
      action: string;
      metadata: Record<string, unknown> | null;
    }>;
    expect(platformLog.map((e) => e.action)).toEqual(
      expect.arrayContaining([
        "workspace.created",
        "storage.target.saved",
        "settings.platform.updated",
        "settings.tenant_override.set",
      ]),
    );
    // What happens inside a workspace stays in that workspace's own trail.
    expect(platformLog.map((e) => e.action)).not.toContain("auth.login");
    expect(platformLog.find((e) => e.action === "settings.tenant_override.set")!.metadata).toMatchObject({
      workspace: "globex",
    });
    expect((await owner.get("/api/v1/platform/audit/verify")).body.ok).toBe(true);
  });

  it("exports the whole record however long it is, and puts up with nonsense paging", async () => {
    const tenant = (await t.core.tenants.findById(raviSession.tenant.id))!;
    const trail = await t.core.tenants.scope(tenant);
    // More than two pages of entries.
    for (let i = 0; i < 450; i++) {
      await t.core.audit.record(trail, { actor: SYSTEM_ACTOR, action: "test.filler", metadata: { i } });
    }
    const existing = (await ravi.get("/api/v1/audit/verify")).body.entries as number;

    const csv = await ravi.get("/api/v1/audit/export");
    const lines = csv.text.trim().split("\n");
    // The header, every entry that existed, and the entry that records this export.
    expect(lines).toHaveLength(1 + existing + 1);
    expect(new Set(lines.slice(1).map((line) => line.split(",")[0])).size).toBe(existing + 1);

    expect((await ravi.get("/api/v1/audit?limit=abc&before=xyz")).status).toBe(200);
    expect((await ravi.get("/api/v1/audit?limit=1.5")).body.entries).toHaveLength(1);
  });
});

describe("rate limiting", () => {
  it("slows down repeated wrong passwords", async () => {
    const limited = createApp(t.core, { rateLimits: true, rateLimitPrefix: `vyron:test:${randomToken(6)}` });
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      statuses.push(
        (
          await request(limited)
            .post("/api/v1/auth/login")
            .set(TENANT_HEADER, "acme")
            .send({ email: "owner@acme.com", password: "wrong-wrong-wrong" })
        ).status,
      );
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });
});
