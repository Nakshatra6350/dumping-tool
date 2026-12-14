import { eq } from "drizzle-orm";
import mysql, { type RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PlatformOwnerSeed } from "../config";
import { parseMysqlUrl, quoteIdentifier } from "../db/mysql";
import { sessions, users } from "../db/tenant/schema";
import { AppError } from "../errors";
import { createTestCore, type TestCore } from "../testing/harness";
import type { RequestMeta } from "./service";

let t: TestCore;
const meta: RequestMeta = { ip: "203.0.113.7", userAgent: "vitest", requestId: "req-auth" };
const PASSWORD = "correct-horse-battery";

/** Who runs this installation, as the server's settings would name them. */
const OWNER: PlatformOwnerSeed = {
  workspace: "hq-team",
  workspaceName: "HQ Team",
  ownerName: "Olivia Owner",
  email: "olivia@hq.test",
  password: "the-owners-own-passphrase",
};

beforeAll(async () => {
  t = await createTestCore({ platformOwner: OWNER });
});

afterAll(async () => {
  await t.cleanup();
});

const failure = async (promise: Promise<unknown>): Promise<AppError> => {
  try {
    await promise;
  } catch (err) {
    if (err instanceof AppError) return err;
    throw err;
  }
  throw new Error("expected the call to fail");
};

const signup = (slug: string, email: string, workspaceName = "Acme", password = PASSWORD) =>
  t.core.auth.signup(
    slug,
    { name: "Asha Rao", email, password, workspaceName, locale: "hi", timezone: "Asia/Kolkata" },
    meta,
  );

const workspace = async (slug: string) => (await t.core.tenants.findBySlug(slug))!;

const login = async (slug: string, email: string, password = PASSWORD) =>
  t.core.auth.login(await workspace(slug), { email, password }, meta);

/** Every row of every table in the platform database, as one text. */
const platformDatabaseContents = async (): Promise<string> => {
  const { host, port, user, password } = parseMysqlUrl(t.config.database.adminUrl);
  const database = parseMysqlUrl(t.config.database.url).database!;
  const admin = await mysql.createConnection({ host, port, user, password });
  try {
    const [tables] = await admin.query<RowDataPacket[]>(
      "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?",
      [database],
    );
    const dump: unknown[] = [];
    for (const table of tables) {
      const [rows] = await admin.query(
        `SELECT * FROM ${quoteIdentifier(database)}.${quoteIdentifier(String(table.name))}`,
      );
      dump.push(table.name, rows);
    }
    return JSON.stringify(dump);
  } finally {
    await admin.end();
  }
};

describe("the platform owner", () => {
  it("is created when the server starts, from its settings, in a workspace of its own", async () => {
    const tenant = await workspace(OWNER.workspace);
    expect(tenant).toMatchObject({ slug: "hq-team", name: "HQ Team", status: "active", isPlatform: true });
    expect((await t.core.tenants.connection(tenant)).dbName).toBe(`${t.config.database.tenantPrefix}hq_team`);

    const { session } = await login(OWNER.workspace, OWNER.email, OWNER.password);
    expect(session).toMatchObject({
      role: "owner",
      isPlatformAdmin: true,
      user: { name: "Olivia Owner", email: "olivia@hq.test", role: "owner" },
    });
    // The password from the settings is stored as a slow hash, like any other.
    expect(session.user.passwordHash.startsWith("scrypt$")).toBe(true);
    expect(session.user.passwordHash).not.toContain(OWNER.password);

    // The workspace's own record says the system created it, not a visitor.
    const trail = await t.core.audit.list(await t.core.tenants.scope(tenant));
    const creation = trail.entries.filter((e) => ["workspace.created", "auth.signup"].includes(e.action));
    expect(creation.map((e) => [e.action, e.actorType, e.ip])).toEqual([
      ["auth.signup", "system", null],
      ["workspace.created", "system", null],
    ]);
  });

  it("is created once: starting again does nothing, whatever the settings say by then", async () => {
    const before = await t.core.tenants.list();
    expect(await t.core.auth.ensurePlatformOwner(OWNER)).toEqual({ state: "ready" });
    expect(await t.core.auth.ensurePlatformOwner(null)).toEqual({ state: "ready" });
    expect(
      await t.core.auth.ensurePlatformOwner({
        ...OWNER,
        workspace: "elsewhere",
        email: "someone@else.test",
        password: "a-different-passphrase",
      }),
    ).toEqual({ state: "ready" });

    // A restart is the same check again.
    await t.core.init();
    expect(await t.core.tenants.list()).toEqual(before);
    expect(await t.core.tenants.findBySlug("elsewhere")).toBeNull();
    expect((await login(OWNER.workspace, OWNER.email, OWNER.password)).session.isPlatformAdmin).toBe(true);
    expect((await failure(login(OWNER.workspace, OWNER.email, "a-different-passphrase"))).status).toBe(401);
  });

  it("is an owner of that workspace: another role there does not run the platform", async () => {
    const owner = await login(OWNER.workspace, OWNER.email, OWNER.password);
    const db = await t.core.tenants.db(owner.session.tenant);
    await db.update(users).set({ role: "admin" }).where(eq(users.id, owner.session.user.id));
    expect((await t.core.auth.resolve(owner.session.tenant, owner.token))!.isPlatformAdmin).toBe(false);
    await db.update(users).set({ role: "owner" }).where(eq(users.id, owner.session.user.id));
    expect((await t.core.auth.resolve(owner.session.tenant, owner.token))!.isPlatformAdmin).toBe(true);
  });
});

describe("an installation that has no owner yet", () => {
  let fresh: TestCore;
  const visitor = { name: "Early Bird", email: "early@bird.test", password: PASSWORD, workspaceName: "Mine" };

  beforeAll(async () => {
    fresh = await createTestCore();
  });

  afterAll(async () => {
    await fresh.cleanup();
  });

  it("stays closed: being first to arrive gains nothing", async () => {
    expect(await fresh.core.auth.ensurePlatformOwner(null)).toEqual({ state: "not_configured" });
    expect(await fresh.core.auth.isSetUp()).toBe(false);
    expect(await fresh.core.auth.signupOpen()).toBe(false);

    const error = await failure(fresh.core.auth.signup("early-bird", visitor, meta));
    expect(error.code).toBe("setup_required");
    expect(error.status).toBe(403);
    expect(await fresh.core.tenants.list()).toEqual([]);
  });

  it("does not start with settings that name an address somebody else has", async () => {
    await fresh.core.tenants.provision({ slug: "taken", name: "Taken" });
    await expect(fresh.core.auth.ensurePlatformOwner({ ...OWNER, workspace: "taken" })).rejects.toThrow(
      /platform workspace "taken" \(PLATFORM_WORKSPACE\) could not be created/,
    );
    // The workspace that has the address is untouched, and still does not run the platform.
    expect((await fresh.core.tenants.findBySlug("taken"))!.isPlatform).toBeNull();
    expect(await fresh.core.auth.isSetUp()).toBe(false);
  });

  it("gets exactly one owner when several servers start at the same moment", async () => {
    const results = await Promise.all([
      fresh.core.auth.ensurePlatformOwner(OWNER),
      fresh.core.auth.ensurePlatformOwner(OWNER),
      fresh.core.auth.ensurePlatformOwner(OWNER),
    ]);
    const states = results.map((result) => result.state);
    expect(states.filter((state) => state === "created")).toHaveLength(1);
    // The others found it done, or being done.
    expect(states.every((state) => ["created", "ready", "pending"].includes(state))).toBe(true);

    const platform = (await fresh.core.tenants.list()).filter((tenant) => tenant.isPlatform);
    expect(platform.map((tenant) => tenant.slug)).toEqual(["hq-team"]);
    const db = await fresh.core.tenants.db(platform[0]!);
    expect(await db.select().from(users)).toHaveLength(1);
  });

  it("opens once it has its owner", async () => {
    expect(await fresh.core.auth.isSetUp()).toBe(true);
    expect(await fresh.core.auth.signupOpen()).toBe(true);
    const created = await fresh.core.auth.signup("early-bird", visitor, meta);
    expect(created.session.tenant.slug).toBe("early-bird");
    expect(created.session.isPlatformAdmin).toBe(false);
  });
});

describe("sign-up", () => {
  it("creates a workspace at the address, and the account inside that workspace's own database", async () => {
    const { token, session } = await signup("acme", "asha@acme.com");

    expect(session.role).toBe("owner");
    // Owning a workspace is not owning the platform.
    expect(session.isPlatformAdmin).toBe(false);
    expect(session.user).toMatchObject({
      email: "asha@acme.com",
      role: "owner",
      locale: "hi",
      timezone: "Asia/Kolkata",
    });
    expect(session.tenant).toMatchObject({ slug: "acme", name: "Acme", status: "active", isPlatform: null });
    // The password is stored as a slow hash, never in the clear.
    expect(session.user.passwordHash.startsWith("scrypt$")).toBe(true);
    expect(session.user.passwordHash).not.toContain(PASSWORD);

    const resolved = await t.core.auth.resolve(session.tenant, token);
    expect(resolved).toMatchObject({
      role: "owner",
      user: { id: session.user.id },
      tenant: { id: session.tenant.id },
    });

    // The account and its session are rows in the workspace's database.
    const db = await t.core.tenants.db(session.tenant);
    expect(await db.select({ email: users.email, role: users.role }).from(users)).toEqual([
      { email: "asha@acme.com", role: "owner" },
    ]);
    const [row] = await db.select().from(sessions).where(eq(sessions.id, session.sessionId));
    // Only a hash of the session token is stored.
    expect(row!.tokenHash).not.toBe(token);
    expect(row!.ip).toBe("203.0.113.7");
  });

  it("keeps accounts per workspace: the same email in two workspaces is two separate accounts", async () => {
    await signup("globex", "ravi@globex.com", "Globex");
    const other = await signup("initech", "asha@acme.com", "Initech", "a-different-passphrase");
    expect(other.session.user.id).not.toBe((await login("acme", "asha@acme.com")).session.user.id);

    // Each password works only in its own workspace.
    expect((await failure(login("acme", "asha@acme.com", "a-different-passphrase"))).status).toBe(401);
    expect((await failure(login("initech", "asha@acme.com", PASSWORD))).status).toBe(401);
    expect((await login("initech", "asha@acme.com", "a-different-passphrase")).session.tenant.slug).toBe(
      "initech",
    );

    // And a session from one workspace means nothing in another.
    expect(await t.core.auth.resolve(await workspace("acme"), other.token)).toBeNull();
    expect(await t.core.auth.resolve(await workspace("initech"), other.token)).not.toBeNull();
  });

  it("keeps people out of the platform database altogether", async () => {
    const contents = await platformDatabaseContents();
    expect(contents).toContain("globex");
    expect(contents).toContain("hq-team");
    for (const personal of [
      "asha@acme.com",
      "ravi@globex.com",
      "Asha Rao",
      "203.0.113.7",
      "scrypt$",
      // The platform owner is a person in a workspace like any other.
      OWNER.email,
      OWNER.ownerName,
      OWNER.password,
    ]) {
      expect(contents, personal).not.toContain(personal);
    }
  });

  it("refuses an address that is taken, and leaves the workspace there untouched", async () => {
    const before = (await t.core.tenants.list()).length;
    const error = await failure(signup("acme", "intruder@example.com", "Duplicate"));
    expect(error.code).toBe("workspace_exists");
    expect(error.status).toBe(409);
    expect((await t.core.tenants.list()).length).toBe(before);
    const db = await t.core.tenants.db(await workspace("acme"));
    expect((await db.select().from(users)).map((u) => u.email)).toEqual(["asha@acme.com"]);
    // The platform's own address is taken like any other.
    expect((await failure(signup(OWNER.workspace, "intruder@example.com"))).code).toBe("workspace_exists");
  });

  it("two simultaneous sign-ups for the same address cannot both succeed", async () => {
    const before = (await t.core.tenants.list()).length;
    const results = await Promise.allSettled([
      signup("race", "a@race.com", "Race A"),
      signup("race", "b@race.com", "Race B"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((rejected.reason as AppError).code).toBe("workspace_exists");
    // Exactly one workspace was created, with exactly one account: the winner's.
    expect((await t.core.tenants.list()).length).toBe(before + 1);
    const db = await t.core.tenants.db(await workspace("race"));
    expect(await db.select().from(users)).toHaveLength(1);
  });

  it("never leaves a workspace behind that nobody can sign in to", async () => {
    const before = (await t.core.tenants.list()).length;
    // A name longer than the column makes creating the first account fail.
    await expect(
      t.core.auth.signup(
        "ownerless",
        { name: "N".repeat(200), email: "n@example.com", password: PASSWORD, workspaceName: "Ownerless" },
        meta,
      ),
    ).rejects.toThrow();
    expect(await t.core.tenants.findBySlug("ownerless")).toBeNull();
    expect((await t.core.tenants.list()).length).toBe(before);
  });

  it("can be closed by the platform owner", async () => {
    const owner = { type: "platform" as const, id: null, label: "owner" };
    expect(await t.core.auth.signupOpen()).toBe(true);
    await t.core.settings.setPlatform("signup.enabled", false, owner);
    expect(await t.core.auth.signupOpen()).toBe(false);
    expect((await failure(signup("latecomer", "late@comer.com"))).code).toBe("signup_disabled");
    expect(await t.core.tenants.findBySlug("latecomer")).toBeNull();
    await t.core.settings.setPlatform("signup.enabled", true, owner);
  });
});

describe("login and sessions", () => {
  it("rejects a wrong password and an unknown email with the same message", async () => {
    const wrong = await failure(login("acme", "asha@acme.com", "nope-nope-nope"));
    const unknown = await failure(login("acme", "nobody@nowhere.com", "nope-nope-nope"));
    // Known in another workspace is still unknown here.
    const elsewhere = await failure(login("acme", "ravi@globex.com"));
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(elsewhere.status).toBe(401);
    expect(wrong.code).toBe("invalid_credentials");
    expect(wrong.message).toBe(unknown.message);
    expect(wrong.message).toBe(elsewhere.message);
  });

  it("signs in, and signing out revokes the session", async () => {
    const acme = await workspace("acme");
    const { token, session } = await login("acme", "asha@acme.com");
    expect(session.role).toBe("owner");
    expect(await t.core.auth.resolve(acme, token)).not.toBeNull();
    await t.core.auth.logout(acme, token);
    expect(await t.core.auth.resolve(acme, token)).toBeNull();
    expect(await t.core.auth.resolve(acme, "made-up-token")).toBeNull();
  });

  it("stops honouring an expired session", async () => {
    const acme = await workspace("acme");
    const { token, session } = await login("acme", "asha@acme.com");
    await (
      await t.core.tenants.db(acme)
    )
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.id, session.sessionId));
    expect(await t.core.auth.resolve(acme, token)).toBeNull();
  });

  it("changing the password signs out every other device", async () => {
    const globex = await workspace("globex");
    const laptop = await login("globex", "ravi@globex.com");
    const phone = await login("globex", "ravi@globex.com");

    const wrong = await failure(
      t.core.auth.changePassword(
        laptop.session,
        { currentPassword: "not-my-password", newPassword: "a-brand-new-password" },
        meta,
      ),
    );
    expect(wrong.code).toBe("wrong_password");

    await t.core.auth.changePassword(
      laptop.session,
      { currentPassword: PASSWORD, newPassword: "a-brand-new-password" },
      meta,
    );
    expect(await t.core.auth.resolve(globex, laptop.token)).not.toBeNull();
    expect(await t.core.auth.resolve(globex, phone.token)).toBeNull();
    expect((await failure(login("globex", "ravi@globex.com"))).status).toBe(401);
    expect((await login("globex", "ravi@globex.com", "a-brand-new-password")).session.role).toBe("owner");
  });

  it("lets the platform owner replace the password the settings gave them, for good", async () => {
    const owner = await login(OWNER.workspace, OWNER.email, OWNER.password);
    await t.core.auth.changePassword(
      owner.session,
      { currentPassword: OWNER.password, newPassword: "chosen-after-first-sign-in" },
      meta,
    );
    // The settings still hold the old one. Starting again must not bring it back.
    await t.core.init();
    expect((await failure(login(OWNER.workspace, OWNER.email, OWNER.password))).status).toBe(401);
    expect(
      (await login(OWNER.workspace, OWNER.email, "chosen-after-first-sign-in")).session.isPlatformAdmin,
    ).toBe(true);
  });

  it("updates a person's own details in their workspace", async () => {
    const { session } = await login("acme", "asha@acme.com");
    const updated = await t.core.auth.updateProfile(session, {
      name: "Asha R.",
      locale: "en",
      timezone: "UTC",
    });
    expect(updated).toMatchObject({ name: "Asha R.", locale: "en", timezone: "UTC" });
    // The account with the same email in another workspace is a different one, and is unchanged.
    const other = await login("initech", "asha@acme.com", "a-different-passphrase");
    expect(other.session.user.name).toBe("Asha Rao");
  });

  it("writes sign-ups, logins and failures to the workspace's own audit trail", async () => {
    const globexLog = await t.core.audit.list(await t.core.tenants.scope(await workspace("globex")), {
      limit: 200,
    });
    expect(globexLog.entries.map((e) => e.action)).toEqual(
      expect.arrayContaining([
        "workspace.created",
        "auth.signup",
        "auth.login",
        "auth.login_failed",
        "auth.password_changed",
      ]),
    );
    const failed = globexLog.entries.filter((e) => e.action === "auth.login_failed");
    expect(failed.every((e) => e.actorLabel === "ravi@globex.com" && e.ip === "203.0.113.7")).toBe(true);
    // Someone who signed up is named as having created their workspace.
    expect(globexLog.entries.find((e) => e.action === "workspace.created")).toMatchObject({
      actorType: "user",
      actorLabel: "ravi@globex.com",
    });

    // The platform's trail only notes that workspaces appeared, and names nobody.
    const platformLog = await t.core.audit.list(t.core.platformScope, { limit: 200 });
    const created = platformLog.entries.filter((e) => e.action === "workspace.created");
    expect(created.map((e) => e.metadata?.workspace)).toEqual(
      expect.arrayContaining(["hq-team", "acme", "globex", "initech", "race"]),
    );
    expect(created.every((e) => e.actorType === "system" && e.ip === null)).toBe(true);
    expect(created.find((e) => e.metadata?.workspace === "hq-team")!.metadata).toMatchObject({
      runsPlatform: true,
    });
    expect(platformLog.entries.map((e) => e.action)).not.toContain("auth.login");

    expect(JSON.stringify([globexLog, platformLog])).not.toContain(PASSWORD);
    expect(JSON.stringify([globexLog, platformLog])).not.toContain(OWNER.password);
    expect(await t.core.audit.verify(await t.core.tenants.scope(await workspace("globex")))).toMatchObject({
      ok: true,
    });
    expect(await t.core.audit.verify(t.core.platformScope)).toMatchObject({ ok: true });
  });
});
