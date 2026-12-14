import { appendFileSync, cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import mysql, { type RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCore } from "../core";
import { createTestCore, type TestCore } from "../testing/harness";
import { MigrationChangedError, loadMigrations, runMigrations } from "./migrator";
import { createHandle, parseMysqlUrl, quoteIdentifier } from "./mysql";
import { tenants } from "./platform/schema";

let t: TestCore;
let admin: mysql.Connection;
let platformDb: string;
const scratch: string[] = [];

/** A copy of a migrations folder that a test may add to or edit. */
const copyOf = (source: string): string => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "vyron-migrations-"));
  scratch.push(dir);
  cpSync(source, dir, { recursive: true });
  return dir;
};

/** What a database's own record says was applied to it. */
const recorded = async (database: string): Promise<string[]> => {
  const [rows] = await admin.query<RowDataPacket[]>(
    `SELECT name FROM ${quoteIdentifier(database)}.schema_migrations ORDER BY name`,
  );
  return rows.map((row) => String(row.name));
};

const hasTable = async (database: string, table: string): Promise<boolean> => {
  const [rows] = await admin.query<RowDataPacket[]>(
    "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?",
    [database, table],
  );
  return rows.length > 0;
};

const names = (set: "platform" | "tenant", dir = t.config.migrationsDir) =>
  loadMigrations(dir, set).map((m) => m.name);

/** The name of a tenant's own database. */
const dbNameOf = async (tenant: { id: string }): Promise<string> =>
  (await t.core.tenants.connection(tenant)).dbName;

beforeAll(async () => {
  t = await createTestCore();
  const { host, port, user, password } = parseMysqlUrl(t.config.database.adminUrl);
  admin = await mysql.createConnection({ host, port, user, password });
  platformDb = parseMysqlUrl(t.config.database.url).database!;
});

afterAll(async () => {
  await admin.end();
  await t.cleanup();
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/**
 * These tests tell one story in order: a first release, then a second release
 * that adds a migration to each set, then a third. Each builds on the databases
 * the one before left behind, which is exactly what a real deployment does.
 */
describe("migrations at start-up", () => {
  /** The migrations folder as it stands after the latest release in the story. */
  let released: string;

  it("applies every platform migration once and records each by name", async () => {
    // createTestCore has already started the app once against an empty database.
    expect(await recorded(platformDb)).toEqual(names("platform"));

    const again = await runMigrations(
      t.core.platform.pool,
      loadMigrations(t.config.migrationsDir, "platform"),
    );
    expect(again.applied).toEqual([]);
    expect(again.current).toBe(names("platform").at(-1));

    const [rows] = await admin.query<RowDataPacket[]>(
      `SELECT name, checksum, applied_at, duration_ms FROM ${quoteIdentifier(platformDb)}.schema_migrations`,
    );
    expect(rows[0]).toMatchObject({
      name: "0000_initial",
      checksum: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(rows[0]!.applied_at).toBeInstanceOf(Date);
  });

  it("gives every tenant database its own record, and notes its version in the list of tenants", async () => {
    const acme = await t.core.tenants.provision({ slug: "acme", name: "Acme" });
    expect(await recorded(await dbNameOf(acme))).toEqual(names("tenant"));
    expect(acme.schemaVersion).toBe(names("tenant").at(-1));
    expect(acme.migratedAt).toBeInstanceOf(Date);
  });

  it("runs a new migration once on the platform and once on every tenant, old and new", async () => {
    const globex = await t.core.tenants.provision({ slug: "globex", name: "Globex" });
    const before = await t.core.tenants.list();

    // The second release adds one migration to each set.
    released = copyOf(t.config.migrationsDir);
    writeFileSync(
      path.join(released, "platform", "0001_add_announcements.sql"),
      "CREATE TABLE `announcements` (`id` char(26) NOT NULL, `text` varchar(255) NOT NULL, PRIMARY KEY (`id`));\n",
    );
    writeFileSync(
      path.join(released, "tenant", "0001_add_notes.sql"),
      "CREATE TABLE `notes` (`id` char(26) NOT NULL, PRIMARY KEY (`id`));\n--> statement-breakpoint\nCREATE INDEX `idx_notes_id` ON `notes` (`id`);\n",
    );

    const release = createCore({ ...t.config, migrationsDir: released });
    try {
      await release.init();

      expect(await recorded(platformDb)).toEqual(["0000_initial", "0001_add_announcements"]);
      expect(await hasTable(platformDb, "announcements")).toBe(true);
      for (const tenant of before) {
        const dbName = await dbNameOf(tenant);
        expect(await recorded(dbName), tenant.name).toEqual(["0000_initial", "0001_add_notes"]);
        expect(await hasTable(dbName, "notes"), tenant.name).toBe(true);
      }
      const after = await release.tenants.list();
      expect(after.map((tenant) => tenant.schemaVersion)).toEqual(after.map(() => "0001_add_notes"));

      // Starting again finds nothing to do, and says so.
      const summary = await release.tenants.migrateAll();
      expect(summary).toEqual({ upToDate: before.length, migrated: [], failed: [] });
      expect(await recorded(await dbNameOf(globex))).toHaveLength(2);

      // A tenant created after the release gets both migrations from the start.
      const initech = await release.tenants.provision({ slug: "initech", name: "Initech" });
      expect(await recorded(await dbNameOf(initech))).toEqual(["0000_initial", "0001_add_notes"]);
      expect(initech.schemaVersion).toBe("0001_add_notes");
    } finally {
      await release.close();
    }

    // During a rolling deploy the previous release is still running against the
    // newer databases. It must keep starting, and must not undo anything.
    await t.core.init();
    expect(await recorded(platformDb)).toEqual(["0000_initial", "0001_add_announcements"]);
    const versions = (await t.core.tenants.list()).map((tenant) => tenant.schemaVersion);
    expect(versions).toEqual(versions.map(() => "0001_add_notes"));
  });

  it("carries on with the other tenants when one fails, and says exactly what failed", async () => {
    // The third release adds a tenant migration with two statements.
    released = copyOf(released);
    writeFileSync(
      path.join(released, "tenant", "0002_add_tags.sql"),
      "CREATE TABLE `tags` (`id` char(26) NOT NULL);\n--> statement-breakpoint\nCREATE INDEX `idx_tags` ON `tags` (`id`);\n",
    );
    const [first, second] = await t.core.tenants.list();
    const [firstDb, secondDb] = [await dbNameOf(first!), await dbNameOf(second!)];
    // Someone has already created that table by hand in one tenant's database.
    await admin.query(`CREATE TABLE ${quoteIdentifier(firstDb)}.tags (id int)`);

    const release = createCore({ ...t.config, migrationsDir: released });
    try {
      const summary = await release.tenants.migrateAll();

      expect(summary.failed).toHaveLength(1);
      expect(summary.failed[0]).toMatchObject({ tenantId: first!.id });
      expect(summary.failed[0]!.error).toMatch(
        /0002_add_tags failed on .* at statement 1 of 2: .*already exists/,
      );
      expect(summary.migrated.map((m) => m.tenantId)).toContain(second!.id);

      // The failed migration is not recorded, so it is tried again once the cause is fixed.
      expect(await recorded(firstDb)).not.toContain("0002_add_tags");
      expect(await recorded(secondDb)).toContain("0002_add_tags");

      await admin.query(`DROP TABLE ${quoteIdentifier(firstDb)}.tags`);
      const retry = await release.tenants.migrateAll();
      expect(retry.failed).toEqual([]);
      expect(await recorded(firstDb)).toContain("0002_add_tags");
    } finally {
      await release.close();
    }
  });

  it("refuses to start when a migration was edited after it was applied", async () => {
    // In the platform set...
    const platformEdit = copyOf(released);
    appendFileSync(path.join(platformEdit, "platform", "0000_initial.sql"), "\n-- a late tweak\n");
    const one = createCore({ ...t.config, migrationsDir: platformEdit });
    try {
      await expect(one.init()).rejects.toThrow(MigrationChangedError);
      await expect(one.init()).rejects.toThrow(/0000_initial was changed after it was applied/);
    } finally {
      await one.close();
    }

    // ...and in the tenant set, even though every tenant is up to date and none of
    // them would otherwise be opened at all.
    const tenantEdit = copyOf(released);
    appendFileSync(path.join(tenantEdit, "tenant", "0000_initial.sql"), "\n-- a late tweak\n");
    const two = createCore({ ...t.config, migrationsDir: tenantEdit });
    try {
      const behind = (await two.tenants.list()).filter((tenant) => tenant.schemaVersion !== "0002_add_tags");
      expect(behind).toEqual([]);
      await expect(two.tenants.migrateAll()).rejects.toThrow(MigrationChangedError);
    } finally {
      await two.close();
    }
  });

  it("keeps the list of tenants and the tenant databases in agreement", async () => {
    const all = await t.core.platform.db.select().from(tenants);
    expect(all.length).toBeGreaterThanOrEqual(3);
    for (const tenant of all) {
      expect((await recorded(await dbNameOf(tenant))).at(-1), tenant.name).toBe(tenant.schemaVersion);
    }
  });
});

describe("the migration runner", () => {
  const emptyDatabase = async (suffix: string) => {
    const name = `${t.config.database.tenantPrefix}${suffix}`;
    await admin.query(`CREATE DATABASE ${quoteIdentifier(name)}`);
    const { host, port, user, password } = parseMysqlUrl(t.config.database.adminUrl);
    const open = () => createHandle({ host, port, user, password, database: name, connectionLimit: 2 });
    return { name, open };
  };

  it("applies each migration once when two servers start at the same moment", async () => {
    const { name, open } = await emptyDatabase("race");
    const [a, b] = [open(), open()];
    try {
      const migrations = loadMigrations(t.config.migrationsDir, "tenant");
      const results = await Promise.all([
        runMigrations(a.pool, migrations),
        runMigrations(b.pool, migrations),
      ]);
      expect(results.map((r) => r.applied.length).sort()).toEqual([0, migrations.length]);
      expect(await recorded(name)).toEqual(migrations.map((m) => m.name));
    } finally {
      await Promise.all([a.pool.end(), b.pool.end()]);
      await admin.query(`DROP DATABASE ${quoteIdentifier(name)}`);
    }
  });

  it("explains what to do about a database made by an earlier development version", async () => {
    const { name, open } = await emptyDatabase("old");
    const handle = open();
    try {
      await admin.query(`CREATE TABLE ${quoteIdentifier(name)}.__drizzle_migrations (id int)`);
      await expect(
        runMigrations(handle.pool, loadMigrations(t.config.migrationsDir, "tenant")),
      ).rejects.toThrow(/pnpm db:reset/);
    } finally {
      await handle.pool.end();
      await admin.query(`DROP DATABASE ${quoteIdentifier(name)}`);
    }
  });
});
