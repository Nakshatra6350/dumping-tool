import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Redis } from "ioredis";
import mysql from "mysql2/promise";
import { describe, expect, it } from "vitest";
import type { RequestMeta } from "../auth/service";
import type { PlatformOwnerSeed } from "../config";
import { createCore } from "../core";
import { parseMysqlUrl, quoteIdentifier } from "../db/mysql";
import { createTestCore } from "../testing/harness";
import { assertSafeToReset, resetDevelopmentData } from "./reset";

const meta: RequestMeta = { ip: "203.0.113.9", userAgent: "vitest", requestId: "req-reset" };

/** The platform owner as a developer's .env would name them. */
const OWNER: PlatformOwnerSeed = {
  workspace: "first",
  workspaceName: "First",
  ownerName: "First Owner",
  email: "first@example.com",
  password: "a long test passphrase",
};

describe("development reset: safety checks", () => {
  it("refuses production, remote databases and storage directories that are too broad", async () => {
    const t = await createTestCore();
    try {
      expect(() => assertSafeToReset(t.config)).not.toThrow();

      expect(() => assertSafeToReset({ ...t.config, isProduction: true })).toThrow(/production/);

      const remote = { ...t.config.database, url: "mysql://root:pw@db.example.com:3306/vyron_platform" };
      expect(() => assertSafeToReset({ ...t.config, database: remote })).toThrow(/not this machine/);
      const remoteAdmin = { ...t.config.database, adminUrl: "mysql://root:pw@10.0.0.5:3306" };
      expect(() => assertSafeToReset({ ...t.config, database: remoteAdmin })).toThrow(/not this machine/);

      for (const localDir of [
        path.parse(os.homedir()).root,
        os.homedir(),
        t.config.rootDir,
        path.dirname(t.config.rootDir),
      ]) {
        expect(() => assertSafeToReset({ ...t.config, storage: { localDir } })).toThrow(/too broad/);
      }
    } finally {
      await t.cleanup();
    }
  });
});

describe("development reset", () => {
  it("erases every workspace, then creates the platform owner again from the settings", async () => {
    const t = await createTestCore({ platformOwner: OWNER });
    const { config } = t;
    const { host, port, user, password } = parseMysqlUrl(config.database.adminUrl);
    const platformDb = parseMysqlUrl(config.database.url).database!;
    const orphanDb = `${config.database.tenantPrefix}orphan`;
    const rateLimitPrefix = `${config.database.tenantPrefix}rl`;
    const admin = await mysql.createConnection({ host, port, user, password });
    const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 1 });

    const exists = async (database: string) => {
      const [rows] = await admin.query<mysql.RowDataPacket[]>(
        "SELECT 1 FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?",
        [database],
      );
      return rows.length > 0;
    };
    const userExists = async (name: string) => {
      const [rows] = await admin.query<mysql.RowDataPacket[]>("SELECT 1 FROM mysql.user WHERE user = ?", [
        name,
      ]);
      return rows.length > 0;
    };

    try {
      // The platform's workspace with something in it, a second workspace, a
      // database left behind by an interrupted sign-up, a stored file and a
      // sign-in counter.
      const first = (await t.core.tenants.findBySlug("first"))!;
      expect(first.isPlatform).toBe(true);
      await t.core.settings.setTenant(first, "storage.download_url_ttl_seconds", 900, {
        type: "user",
        id: null,
        label: OWNER.email,
      });
      const second = await t.core.auth.signup(
        "second",
        { name: "Second", workspaceName: "Second", email: "second@example.com", password: OWNER.password },
        meta,
      );
      const secondConnection = await t.core.tenants.connection(second.session.tenant);
      await admin.query(`CREATE DATABASE ${quoteIdentifier(orphanDb)}`);
      await mkdir(path.join(config.storage.localDir, "tenants", "x"), { recursive: true });
      await writeFile(
        path.join(config.storage.localDir, "tenants", "x", "backup.sql.gz"),
        "not a real backup",
      );
      await redis.set(`${rateLimitPrefix}:login:first@example.com`, "5");
      await redis.set(`${config.database.tenantPrefix}other:keep`, "1");
      await t.core.close();

      const summary = await resetDevelopmentData(config, { rateLimitPrefix });

      expect(summary).toEqual({
        platformWorkspace: "first",
        tenantDatabases: 3,
        mysqlUsers: 2,
        storageEntries: 1,
        rateLimitKeys: 1,
      });
      for (const database of [secondConnection.dbName, orphanDb]) expect(await exists(database)).toBe(false);
      expect(await userExists(secondConnection.dbUser)).toBe(false);
      expect(await readdir(config.storage.localDir)).toEqual([]);
      expect(await redis.exists(`${rateLimitPrefix}:login:first@example.com`)).toBe(0);
      // Keys that are not sign-in counters are not touched.
      expect(await redis.exists(`${config.database.tenantPrefix}other:keep`)).toBe(1);

      // What is left is a first start: only the platform's workspace, brand new,
      // with nothing in it but its owner, who can sign in straight away.
      const fresh = createCore(config);
      try {
        await fresh.init();
        const all = await fresh.tenants.list();
        expect(all.map((tenant) => [tenant.slug, tenant.isPlatform])).toEqual([["first", true]]);
        expect(all[0]!.id).not.toBe(first.id);
        expect(await fresh.settings.tenantValue(all[0]!, "storage.download_url_ttl_seconds")).toBeUndefined();
        expect(await fresh.audit.verify(fresh.platformScope)).toEqual({
          ok: true,
          entries: 1,
          brokenAtSeq: null,
        });

        const again = await fresh.auth.login(all[0]!, { email: OWNER.email, password: OWNER.password }, meta);
        expect(again.session.isPlatformAdmin).toBe(true);
        for (const tenant of all) await fresh.tenants.destroy(tenant);
      } finally {
        await fresh.close();
      }
    } finally {
      await redis.del(`${config.database.tenantPrefix}other:keep`).catch(() => {});
      redis.disconnect();
      await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(orphanDb)}`).catch(() => {});
      await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(platformDb)}`).catch(() => {});
      await admin.end();
      await rm(config.storage.localDir, { recursive: true, force: true });
    }
  });

  it("leaves an installation with no owner when the settings name none", async () => {
    const t = await createTestCore();
    const { config } = t;
    const { host, port, user, password } = parseMysqlUrl(config.database.adminUrl);
    const platformDb = parseMysqlUrl(config.database.url).database!;
    const admin = await mysql.createConnection({ host, port, user, password });
    try {
      await t.core.tenants.provision({ slug: "leftover", name: "Leftover" });
      await t.core.close();

      const summary = await resetDevelopmentData(config, {
        rateLimitPrefix: `${config.database.tenantPrefix}rl`,
      });
      expect(summary).toMatchObject({ platformWorkspace: null, tenantDatabases: 1, mysqlUsers: 1 });

      const fresh = createCore(config);
      try {
        await fresh.init();
        expect(await fresh.tenants.list()).toEqual([]);
        expect(await fresh.auth.isSetUp()).toBe(false);
      } finally {
        await fresh.close();
      }
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(platformDb)}`).catch(() => {});
      await admin.end();
      await rm(config.storage.localDir, { recursive: true, force: true });
    }
  });
});
