import { eq, sql } from "drizzle-orm";
import mysql, { type RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mysqlErrorCode, parseMysqlUrl, quoteIdentifier, type Db } from "../db/mysql";
import { tenantConnections, tenants } from "../db/platform/schema";
import { settings } from "../db/tenant/schema";
import { AppError } from "../errors";
import { newId } from "../ids";
import { createTestCore, type TestCore } from "../testing/harness";
import { tenantDbName } from "./naming";

let t: TestCore;
let admin: mysql.Connection;
let platformDb: string;
let prefix: string;

/** Runs a raw statement and reports MySQL's verdict. */
const attempt = async (db: Db, statement: string): Promise<string> => {
  try {
    await db.execute(sql.raw(statement));
    return "allowed";
  } catch (err) {
    return mysqlErrorCode(err) ?? "unknown error";
  }
};
const DENIED = ["ER_TABLEACCESS_DENIED_ERROR", "ER_DBACCESS_DENIED_ERROR"];

const failure = async (promise: Promise<unknown>): Promise<AppError> => {
  try {
    await promise;
  } catch (err) {
    if (err instanceof AppError) return err;
    throw err;
  }
  throw new Error("expected the call to fail");
};

const tablesOf = async (database: string): Promise<string[]> => {
  const [rows] = await admin.query<RowDataPacket[]>(
    "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME",
    [database],
  );
  return rows.map((row) => String(row.name));
};

const databaseExists = async (database: string): Promise<boolean> => {
  const [rows] = await admin.query<RowDataPacket[]>(
    "SELECT 1 FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?",
    [database],
  );
  return rows.length > 0;
};

beforeAll(async () => {
  t = await createTestCore();
  const { host, port, user, password } = parseMysqlUrl(t.config.database.adminUrl);
  admin = await mysql.createConnection({ host, port, user, password });
  platformDb = parseMysqlUrl(t.config.database.url).database!;
  prefix = t.config.database.tenantPrefix;
});

afterAll(async () => {
  await admin.end();
  await t.cleanup();
});

describe("where data lives", () => {
  it("keeps only the list of tenants, their connections and the platform's own rules in the platform database", async () => {
    expect(await tablesOf(platformDb)).toEqual([
      "platform_audit_heads",
      "platform_audit_log",
      "platform_settings",
      "platform_storage",
      "schema_migrations",
      "tenant_connections",
      "tenant_overrides",
      "tenants",
    ]);
  });

  it("keeps everything that belongs to a tenant, its people included, in that tenant's own database", async () => {
    const tenant = await t.core.tenants.provision({ slug: "layout", name: "Layout" });
    const { dbName } = await t.core.tenants.connection(tenant);
    expect(await tablesOf(dbName)).toEqual([
      "audit_heads",
      "audit_log",
      "schema_migrations",
      "sessions",
      "settings",
      "storage_targets",
      "users",
    ]);
    expect(await t.core.audit.verify(await t.core.tenants.scope(tenant))).toEqual({
      ok: true,
      entries: 0,
      brokenAtSeq: null,
    });
  });
});

describe("tenant provisioning", () => {
  it("names the database and its MySQL user after the workspace address", async () => {
    const acme = await t.core.tenants.provision({ slug: "acme", name: "Acme Corp" });
    const corp = await t.core.tenants.provision({ slug: "acme-corp", name: "Acme Corp" });
    const [a, b] = [await t.core.tenants.connection(acme), await t.core.tenants.connection(corp)];

    expect(acme).toMatchObject({ slug: "acme", name: "Acme Corp", status: "active" });
    expect(a.dbName).toBe(`${prefix}acme`);
    expect(a.dbUser).toBe(a.dbName);
    // Hyphens are not allowed in the names MySQL is given, so they become underscores.
    expect(b.dbName).toBe(`${prefix}acme_corp`);
    expect(await databaseExists(a.dbName)).toBe(true);

    // A long address still gets a MySQL user name of a legal length.
    const long = await t.core.tenants.provision({ slug: "thirty-characters-long-address", name: "Long" });
    const c = await t.core.tenants.connection(long);
    expect(c.dbName).toBe(`${prefix}thirty_characters_long_address`);
    expect(c.dbUser).not.toBe(c.dbName);
    expect(c.dbUser.length).toBeLessThanOrEqual(32);
    expect(await attempt(await t.core.tenants.db(long), "SELECT 1 FROM settings")).toBe("allowed");
  });

  it("gives every tenant its own data key, and stores secrets wrapped", async () => {
    const [acme, corp] = [
      (await t.core.tenants.findBySlug("acme"))!,
      (await t.core.tenants.findBySlug("acme-corp"))!,
    ];
    const connection = await t.core.tenants.connection(acme);
    expect(connection.dbPasswordEnc.startsWith("v1.")).toBe(true);
    expect(connection.dataKeyEnc.startsWith("v1.")).toBe(true);
    const keyA = await t.core.tenants.dataKey(acme);
    const keyB = await t.core.tenants.dataKey(corp);
    expect(keyA).toHaveLength(32);
    expect(keyA.equals(keyB)).toBe(false);
    // The list of tenants itself carries no secrets at all.
    expect(Object.keys(acme).join()).not.toMatch(/password|key|enc/i);
  });

  it("makes no tenant the platform's by itself, however early it was created", async () => {
    const all = await t.core.tenants.list();
    expect(all.length).toBeGreaterThan(0);
    expect(all.map((tenant) => tenant.isPlatform)).toEqual(all.map(() => null));
    expect(await t.core.tenants.hasPlatformTenant()).toBe(false);
  });

  it("creates the platform's own tenant only when asked to, and only one", async () => {
    const platform = await t.core.tenants.provision({ slug: "owners", name: "Owners", platform: true });
    expect(platform).toMatchObject({ status: "active", isPlatform: true });
    expect(await t.core.tenants.hasPlatformTenant()).toBe(true);

    const second = await failure(
      t.core.tenants.provision({ slug: "usurper", name: "Usurper", platform: true }),
    );
    expect(second.code).toBe("platform_exists");
    // The attempt removed everything it had created.
    expect(await t.core.tenants.findBySlug("usurper")).toBeNull();
    expect(await databaseExists(`${prefix}usurper`)).toBe(false);
    // An ordinary tenant is still created as usual.
    expect((await t.core.tenants.provision({ slug: "ordinary", name: "Ordinary" })).isPlatform).toBeNull();
  });

  it("lets only one of two servers starting at the same moment create the platform's tenant", async () => {
    const fresh = await createTestCore();
    try {
      const results = await Promise.allSettled([
        fresh.core.tenants.provision({ slug: "one", name: "One", platform: true }),
        fresh.core.tenants.provision({ slug: "two", name: "Two", platform: true }),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
      expect((lost.reason as AppError).code).toBe("platform_exists");
      const left = await fresh.core.tenants.list();
      expect(left.map((tenant) => tenant.isPlatform)).toEqual([true]);
    } finally {
      await fresh.cleanup();
    }
  });

  it("refuses an address that is taken, and gives it to one of two people who ask at once", async () => {
    expect((await failure(t.core.tenants.provision({ slug: "acme", name: "Second Acme" }))).code).toBe(
      "workspace_exists",
    );
    // The first workspace is untouched.
    expect((await t.core.tenants.findBySlug("acme"))!.name).toBe("Acme Corp");

    const before = (await t.core.tenants.list()).length;
    const results = await Promise.allSettled([
      t.core.tenants.provision({ slug: "contested", name: "A" }),
      t.core.tenants.provision({ slug: "contested", name: "B" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((lost.reason as AppError).code).toBe("workspace_exists");
    expect((await t.core.tenants.list()).length).toBe(before + 1);
    // The loser did not disturb the winner's database.
    const winner = (await t.core.tenants.findBySlug("contested"))!;
    expect(await attempt(await t.core.tenants.db(winner), "SELECT 1 FROM users")).toBe("allowed");
  });

  it("refuses addresses that are malformed or reserved", async () => {
    for (const slug of ["Acme", "ac", "acme corp", "acme_corp", "www", "admin", "-acme", "a".repeat(31)]) {
      const error = await failure(t.core.tenants.provision({ slug, name: "Nope" }));
      expect(error.code, slug).toBe("invalid_workspace");
    }
  });

  it("removes everything again when setting the tenant up fails", async () => {
    const before = (await t.core.tenants.list()).length;
    await expect(
      t.core.tenants.provision({ slug: "doomed", name: "Doomed" }, async () => {
        // By now the database, its user and its tables exist.
        expect(await tablesOf(`${prefix}doomed`)).toContain("users");
        throw new Error("the first account could not be created");
      }),
    ).rejects.toThrow("the first account could not be created");

    expect(await t.core.tenants.findBySlug("doomed")).toBeNull();
    expect((await t.core.tenants.list()).length).toBe(before);
    expect(await databaseExists(`${prefix}doomed`)).toBe(false);
    const [users] = await admin.query<RowDataPacket[]>("SELECT 1 FROM mysql.user WHERE user = ?", [
      `${prefix}doomed`,
    ]);
    expect(users).toHaveLength(0);
    // The address is free again.
    expect((await t.core.tenants.provision({ slug: "doomed", name: "Second Try" })).status).toBe("active");
  });

  it("never touches a database it did not create", async () => {
    // Somebody else's database happens to have the name a workspace would get.
    const squatter = `${prefix}squatter`;
    await admin.query(`CREATE DATABASE ${quoteIdentifier(squatter)}`);
    await admin.query(`CREATE TABLE ${quoteIdentifier(squatter)}.precious (id int)`);
    try {
      const error = await failure(t.core.tenants.provision({ slug: "squatter", name: "Squatter" }));
      expect(error.code).toBe("workspace_unavailable");
      expect(error.status).toBe(409);
      expect(await tablesOf(squatter)).toEqual(["precious"]);
      expect(await t.core.tenants.findBySlug("squatter")).toBeNull();
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(squatter)}`);
    }
  });
});

describe("a tenant whose creation was interrupted", () => {
  /** What is left behind when the server stops while a tenant is being created. */
  const leaveUnfinished = async (slug: string, startedMinutesAgo: number) => {
    const id = newId();
    const dbName = tenantDbName(prefix, slug);
    const started = new Date(Date.now() - startedMinutesAgo * 60_000);
    await t.core.platform.db.insert(tenants).values({
      id,
      slug,
      name: "Unfinished",
      status: "provisioning",
      createdAt: started,
      updatedAt: started,
    });
    await t.core.platform.db
      .insert(tenantConnections)
      .values({ tenantId: id, dbName, dbUser: dbName, dbPasswordEnc: "v1.x", dataKeyEnc: "v1.x" });
    await admin.query(`CREATE DATABASE ${quoteIdentifier(dbName)}`);
    return { id, dbName };
  };

  it("keeps its address while it may still be in progress", async () => {
    const { id, dbName } = await leaveUnfinished("in-progress", 1);
    try {
      expect((await failure(t.core.tenants.provision({ slug: "in-progress", name: "Impatient" }))).code).toBe(
        "workspace_exists",
      );
      expect(await databaseExists(dbName)).toBe(true);
    } finally {
      await t.core.platform.db.delete(tenants).where(eq(tenants.id, id));
      await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(dbName)}`);
    }
  });

  it("gives its address back once it has plainly been abandoned", async () => {
    const { id } = await leaveUnfinished("abandoned", 30);
    const tenant = await t.core.tenants.provision({ slug: "abandoned", name: "Second Try" });
    expect(tenant).toMatchObject({ status: "active", name: "Second Try" });
    expect(tenant.id).not.toBe(id);
    expect(await t.core.tenants.findById(id)).toBeNull();
    expect(await attempt(await t.core.tenants.db(tenant), "SELECT 1 FROM users")).toBe("allowed");
  });

  it("is left alone if its database holds tables Vyron did not create", async () => {
    const { id, dbName } = await leaveUnfinished("not-ours", 30);
    await admin.query(`CREATE TABLE ${quoteIdentifier(dbName)}.precious (id int)`);
    try {
      expect((await failure(t.core.tenants.provision({ slug: "not-ours", name: "Nope" }))).code).toBe(
        "workspace_unavailable",
      );
      expect(await tablesOf(dbName)).toEqual(["precious"]);
    } finally {
      await t.core.platform.db.delete(tenants).where(eq(tenants.id, id));
      await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(dbName)}`);
    }
  });
});

describe("tenant isolation", () => {
  it("a tenant's database credentials cannot read or write another tenant's database", async () => {
    const a = await t.core.tenants.provision({ slug: "tenant-a", name: "Tenant A" });
    const b = await t.core.tenants.provision({ slug: "tenant-b", name: "Tenant B" });
    const nameA = (await t.core.tenants.connection(a)).dbName;
    const nameB = (await t.core.tenants.connection(b)).dbName;

    const dbB = await t.core.tenants.db(b);
    await dbB.insert(settings).values({ key: "secret.of.b", value: "only for B" });

    // Tenant A's own handle works on its own database...
    const dbA = await t.core.tenants.db(a);
    expect(await dbA.select().from(settings)).toEqual([]);

    // ...but MySQL itself refuses it access to B's database, whatever the query.
    expect(DENIED).toContain(await attempt(dbA, `SELECT * FROM \`${nameB}\`.settings`));
    expect(DENIED).toContain(await attempt(dbA, `SELECT * FROM \`${nameB}\`.users`));
    expect(DENIED).toContain(
      await attempt(dbA, `INSERT INTO \`${nameB}\`.settings (\`key\`, value) VALUES ('x', '1')`),
    );
    expect(DENIED).toContain(await attempt(dbA, `DROP TABLE \`${nameB}\`.settings`));
    expect(DENIED).toContain(await attempt(dbA, `USE \`${nameB}\``));
    // Sanity check: the same kind of statement against its own database is allowed.
    expect(await attempt(dbA, `SELECT * FROM \`${nameA}\`.settings`)).toBe("allowed");

    // Nor can it see the platform database, MySQL's own user table, or other tenants' databases.
    expect(DENIED).toContain(await attempt(dbA, `SELECT * FROM \`${platformDb}\`.tenants`));
    expect(DENIED).toContain(await attempt(dbA, `SELECT * FROM \`${platformDb}\`.tenant_connections`));
    expect(DENIED).toContain(await attempt(dbA, `SELECT * FROM mysql.user`));
    const [visible] = (await dbA.execute(sql`SHOW DATABASES`)) as unknown as [Array<{ Database: string }>];
    const names = visible.map((r) => r.Database);
    expect(names).toContain(nameA);
    expect(names).not.toContain(nameB);
    expect(names).not.toContain(platformDb);
  });

  it("the grant does not treat underscores in the database name as wildcards", async () => {
    const a = await t.core.tenants.provision({ slug: "wild-card", name: "Wildcard Check" });
    const { dbName, dbUser } = await t.core.tenants.connection(a);
    const [grants] = await admin.query<RowDataPacket[]>(`SHOW GRANTS FOR ?@'%'`, [dbUser]);
    const text = grants.map((g) => Object.values(g)[0]).join("\n");
    expect(text).toContain(dbName.replace(/_/g, "\\_"));

    // A database whose name differs only where the underscore is stays out of reach.
    const lookalike = dbName.replace("wild_card", "wildxcard");
    await admin.query(`CREATE DATABASE ${quoteIdentifier(lookalike)}`);
    try {
      expect(DENIED).toContain(await attempt(await t.core.tenants.db(a), `USE \`${lookalike}\``));
    } finally {
      await admin.query(`DROP DATABASE ${quoteIdentifier(lookalike)}`);
    }
  });
});

describe("tenant deletion", () => {
  it("drops the database and the MySQL user, and removes every row about the tenant", async () => {
    const tenant = await t.core.tenants.provision({ slug: "short-lived", name: "Short Lived" });
    const { dbName, dbUser } = await t.core.tenants.connection(tenant);
    await t.core.settings.force(tenant, "storage.download_url_ttl_seconds", 120, {
      type: "platform",
      id: null,
      label: "owner",
    });

    await t.core.tenants.destroy(tenant);

    expect(await t.core.tenants.findById(tenant.id)).toBeNull();
    expect(await t.core.tenants.findBySlug("short-lived")).toBeNull();
    expect(await databaseExists(dbName)).toBe(false);
    const [users] = await admin.query<RowDataPacket[]>(`SELECT user FROM mysql.user WHERE user = ?`, [
      dbUser,
    ]);
    expect(users).toHaveLength(0);
    // Its connection and its pinned settings went with it.
    for (const table of ["tenant_connections", "tenant_overrides"]) {
      const [rows] = await admin.query<RowDataPacket[]>(
        `SELECT 1 FROM ${quoteIdentifier(platformDb)}.${table} WHERE tenant_id = ?`,
        [tenant.id],
      );
      expect(rows, table).toHaveLength(0);
    }
  });
});
