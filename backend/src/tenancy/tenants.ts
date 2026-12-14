import { workspaceSlugProblem, type TenantView } from "@vyron/shared";
import { and, asc, count, eq, isNull, ne, notInArray, or } from "drizzle-orm";
import mysql, { type RowDataPacket } from "mysql2/promise";
import { GENESIS_HASH } from "../audit/hash";
import type { AppConfig } from "../config";
import { generateDataKey, type KeyProvider } from "../crypto/keys";
import { randomToken } from "../crypto/tokens";
import { MigrationChangedError, latestMigration, loadMigrations, runMigrations } from "../db/migrator";
import {
  createHandle,
  mysqlErrorCode,
  parseMysqlUrl,
  quoteGrantDatabase,
  quoteIdentifier,
  type Db,
  type DbHandle,
} from "../db/mysql";
import { tenantConnections, tenants } from "../db/platform/schema";
import { tenantScope, type DataScope } from "../db/scope";
import { auditHeads } from "../db/tenant/schema";
import { badRequest, conflict } from "../errors";
import { newId } from "../ids";
import type { Logger } from "../logger";
import {
  tenantDataKeyContext,
  tenantDbPasswordContext,
  type TenantConnection,
  type TenantConnections,
} from "./connections";
import { tenantDbName, tenantDbUser } from "./naming";

export type TenantRecord = typeof tenants.$inferSelect;

export const toTenantView = (t: TenantRecord): TenantView => ({
  id: t.id,
  name: t.name,
  slug: t.slug,
  status: t.status,
  plan: t.plan,
  createdAt: t.createdAt.toISOString(),
});

/** A workspace people can sign in to: fully created, and not removed. */
export const isUsable = (tenant: TenantRecord): boolean =>
  tenant.status !== "provisioning" && tenant.status !== "deleted";

/** What bringing every tenant database up to date did. */
export interface TenantMigrationSummary {
  /** Tenants already at the newest migration. Their databases were not touched. */
  upToDate: number;
  migrated: Array<{ tenantId: string; name: string; applied: string[] }>;
  failed: Array<{ tenantId: string; name: string; error: string }>;
}

/** Runs once a new tenant's database is ready, before the tenant is opened for use. */
export type TenantSetup = (tenant: TenantRecord, scope: DataScope) => Promise<void>;

/** Tenant databases migrated at the same time when many are behind. */
const MIGRATION_CONCURRENCY = 4;
const NOT_MIGRATED: TenantRecord["status"][] = ["deleted", "provisioning"];

/**
 * Creating a tenant takes a second or two. One still unfinished after this long
 * was interrupted (the server stopped half way), and its address is given back.
 */
const ABANDONED_AFTER_MS = 5 * 60_000;

/**
 * The list of tenants and their lifecycle: creating a tenant's isolated
 * database, looking tenants up, keeping its schema up to date, and removing it
 * completely.
 */
export class TenantService {
  constructor(
    private readonly config: Pick<AppConfig, "database" | "migrationsDir">,
    private readonly platform: Db,
    private readonly connections: TenantConnections,
    private readonly keys: KeyProvider,
    private readonly log: Logger,
  ) {}

  // -- Looking tenants up -----------------------------------------------------

  async findById(id: string): Promise<TenantRecord | null> {
    const [row] = await this.platform.select().from(tenants).where(eq(tenants.id, id)).limit(1);
    return row ?? null;
  }

  /** The tenant at a workspace address ("acme"), whatever state it is in. */
  async findBySlug(slug: string): Promise<TenantRecord | null> {
    const [row] = await this.platform.select().from(tenants).where(eq(tenants.slug, slug)).limit(1);
    return row ?? null;
  }

  async list(): Promise<TenantRecord[]> {
    return this.platform.select().from(tenants).orderBy(asc(tenants.createdAt), asc(tenants.id));
  }

  /** Whether the installation has its owner yet: the workspace whose owners run the platform. */
  async hasPlatformTenant(): Promise<boolean> {
    const [row] = await this.platform
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.isPlatform, true))
      .limit(1);
    return row !== undefined;
  }

  // -- A tenant's own database ------------------------------------------------

  /** Where the tenant's database is and which MySQL user owns it. */
  async connection(tenant: Pick<TenantRecord, "id">): Promise<TenantConnection> {
    const connection = await this.connections.find(tenant.id);
    if (!connection) throw new Error(`No database is registered for tenant ${tenant.id}`);
    return connection;
  }

  db(tenant: Pick<TenantRecord, "id">): Promise<Db> {
    return this.connections.db(tenant.id);
  }

  handle(tenant: Pick<TenantRecord, "id">): Promise<DbHandle> {
    return this.connections.handle(tenant.id);
  }

  /** The tenant's settings, storage targets and audit trail (see db/scope.ts). */
  async scope(tenant: Pick<TenantRecord, "id">): Promise<DataScope> {
    return tenantScope(await this.connections.db(tenant.id));
  }

  dataKey(tenant: Pick<TenantRecord, "id">): Promise<Buffer> {
    return this.connections.dataKey(tenant.id);
  }

  // -- Creating and removing --------------------------------------------------

  /**
   * Creates a tenant at a workspace address, with its own database (named after
   * the address), its own MySQL user (which can reach only that database) and
   * its own encryption key, then applies the tenant schema.
   *
   * `setup` runs when the database is ready and before the tenant is opened for
   * use; it is how the first account is created. If anything fails, everything
   * created so far is removed and the address is free again.
   *
   * `platform` makes this the tenant that runs the installation. Only the
   * server's own start-up asks for that (see AuthService.ensurePlatformOwner),
   * never a request, and there can only be one: a second is refused.
   */
  async provision(
    input: { slug: string; name: string; platform?: boolean },
    setup?: TenantSetup,
  ): Promise<TenantRecord> {
    const { slug, name } = input;
    if (workspaceSlugProblem(slug)) {
      throw badRequest("invalid_workspace", "This is not a valid workspace address");
    }
    await this.reclaimIfAbandoned(slug);

    const id = newId();
    const dbName = tenantDbName(this.config.database.tenantPrefix, slug);
    const dbUser = tenantDbUser(dbName);
    const dbPassword = randomToken(32);
    const dbPasswordEnc = await this.keys.wrap(Buffer.from(dbPassword, "utf8"), tenantDbPasswordContext(id));
    const dataKeyEnc = await this.keys.wrap(generateDataKey(), tenantDataKeyContext(id));

    // Reserve the address first. When two people ask for the same one at the
    // same moment, the unique index decides and the other is told it is taken.
    try {
      const now = new Date();
      await this.platform.transaction(async (tx) => {
        await tx
          .insert(tenants)
          .values({ id, slug, name, status: "provisioning", createdAt: now, updatedAt: now });
        await tx
          .insert(tenantConnections)
          .values({ tenantId: id, dbName, dbUser, dbPasswordEnc, dataKeyEnc });
      });
    } catch (err) {
      if (mysqlErrorCode(err) === "ER_DUP_ENTRY") {
        throw conflict("workspace_exists", "A workspace already uses this address");
      }
      throw err;
    }

    const admin = await this.adminConnection();
    // Only what this call created is removed if it fails. A database or user
    // that was already there is somebody else's and is never touched.
    const created = { database: false, user: false };
    try {
      await admin.query(
        `CREATE DATABASE ${quoteIdentifier(dbName)} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`,
      );
      created.database = true;
      await admin.query(`CREATE USER ?@'%' IDENTIFIED BY ?`, [dbUser, dbPassword]);
      created.user = true;
      await admin.query(`GRANT ALL PRIVILEGES ON ${quoteGrantDatabase(dbName)}.* TO ?@'%'`, [dbUser]);

      const { db, pool } = await this.connections.handle(id);
      const schema = await runMigrations(pool, loadMigrations(this.config.migrationsDir, "tenant"));
      await db.insert(auditHeads).values({ scope: "main", lastSeq: 0, lastHash: GENESIS_HASH });

      await setup?.((await this.findById(id))!, tenantScope(db));
      await this.activate(id, schema.current, input.platform === true);

      this.log.info({ tenantId: id, slug, dbName }, "tenant provisioned");
      return (await this.findById(id))!;
    } catch (err) {
      this.log.error({ err, tenantId: id, slug }, "tenant provisioning failed, rolling back");
      await this.connections.close(id);
      if (created.database) {
        await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(dbName)}`).catch(() => {});
      }
      if (created.user) await admin.query(`DROP USER IF EXISTS ?@'%'`, [dbUser]).catch(() => {});
      await this.platform
        .delete(tenants)
        .where(eq(tenants.id, id))
        .catch(() => {});

      const code = mysqlErrorCode(err);
      if (code === "ER_DB_CREATE_EXISTS" || (code === "ER_CANNOT_USER" && !created.user)) {
        // A database or MySQL user with this name exists but belongs to no tenant.
        throw conflict("workspace_unavailable", "This address is not available. Choose another one.");
      }
      throw err;
    } finally {
      await admin.end();
    }
  }

  /**
   * Permanently erases a tenant: its database (and with it its accounts,
   * settings and audit trail), its MySQL user and its rows here, which hold the
   * wrapped data key, so anything it encrypted elsewhere becomes unrecoverable.
   * Used for account deletion and by tests.
   */
  async destroy(tenant: TenantRecord): Promise<void> {
    const connection = await this.connections.find(tenant.id);
    await this.connections.close(tenant.id);
    if (connection) {
      const admin = await this.adminConnection();
      try {
        await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(connection.dbName)}`);
        await admin.query(`DROP USER IF EXISTS ?@'%'`, [connection.dbUser]);
      } finally {
        await admin.end();
      }
    }
    // Its connection and any pinned settings go with it (ON DELETE CASCADE).
    await this.platform.delete(tenants).where(eq(tenants.id, tenant.id));
    this.log.info({ tenantId: tenant.id, slug: tenant.slug }, "tenant destroyed");
  }

  // -- Migrations -------------------------------------------------------------

  /**
   * Brings every tenant database up to date.
   *
   * The tenant list records which migration each tenant is at, so only the
   * tenants that are behind are connected to: a start-up with nothing to do
   * costs a handful of queries, however many tenants there are. One tenant
   * failing does not stop the others; it is reported and stays at its old
   * version.
   *
   * The oldest tenant is always checked as well, even when it is up to date. Its
   * record is what shows whether a migration file has been edited since it was
   * applied. That is the one failure that stops start-up: carrying on would give
   * new tenants a different schema from existing ones.
   */
  async migrateAll(): Promise<TenantMigrationSummary> {
    const latest = latestMigration(this.config.migrationsDir, "tenant");
    const summary: TenantMigrationSummary = { upToDate: 0, migrated: [], failed: [] };
    if (!latest) return summary;

    const live = notInArray(tenants.status, NOT_MIGRATED);
    const behind = await this.platform
      .select()
      .from(tenants)
      .where(and(live, or(isNull(tenants.schemaVersion), ne(tenants.schemaVersion, latest))))
      .orderBy(asc(tenants.createdAt));
    const [{ total } = { total: 0 }] = await this.platform
      .select({ total: count() })
      .from(tenants)
      .where(live);
    summary.upToDate = total - behind.length;

    const [oldest] = await this.platform
      .select()
      .from(tenants)
      .where(live)
      .orderBy(asc(tenants.createdAt))
      .limit(1);
    if (oldest && !behind.some((tenant) => tenant.id === oldest.id)) {
      try {
        await this.migrate(oldest);
      } catch (err) {
        if (err instanceof MigrationChangedError) throw err;
        this.log.warn({ err, tenantId: oldest.id }, "could not check the oldest tenant's migration record");
      }
    }

    const queue = [...behind];
    let changed: MigrationChangedError | null = null;
    const worker = async () => {
      for (let tenant = queue.shift(); tenant && !changed; tenant = queue.shift()) {
        try {
          const applied = await this.migrate(tenant);
          summary.migrated.push({ tenantId: tenant.id, name: tenant.name, applied });
        } catch (err) {
          if (err instanceof MigrationChangedError) {
            changed = err;
            return;
          }
          this.log.error({ err, tenantId: tenant.id }, "tenant migration failed");
          summary.failed.push({ tenantId: tenant.id, name: tenant.name, error: (err as Error).message });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(MIGRATION_CONCURRENCY, behind.length) }, worker));
    if (changed) throw changed;
    return summary;
  }

  /** Applies the migrations one tenant's database is missing and records where it now stands. */
  async migrate(tenant: TenantRecord): Promise<string[]> {
    const { pool } = await this.connections.handle(tenant.id);
    const result = await runMigrations(pool, loadMigrations(this.config.migrationsDir, "tenant"));
    if (result.applied.length > 0 || tenant.schemaVersion !== result.current) {
      await this.platform
        .update(tenants)
        .set({
          schemaVersion: result.current,
          migratedAt: result.applied.length > 0 ? new Date() : tenant.migratedAt,
        })
        .where(eq(tenants.id, tenant.id));
    }
    return result.applied;
  }

  // -- Internals --------------------------------------------------------------

  /**
   * Opens a finished tenant for use, as the platform tenant if asked. The unique
   * index on `is_platform` allows one, so when two servers start at the same
   * moment and both try, one of them is refused and removes what it created.
   */
  private async activate(id: string, schemaVersion: string | null, platform: boolean): Promise<void> {
    const now = new Date();
    try {
      await this.platform
        .update(tenants)
        .set({
          status: "active",
          schemaVersion,
          migratedAt: now,
          updatedAt: now,
          ...(platform ? { isPlatform: true } : {}),
        })
        .where(eq(tenants.id, id));
    } catch (err) {
      if (platform && mysqlErrorCode(err) === "ER_DUP_ENTRY") {
        throw conflict("platform_exists", "This installation already has a platform workspace");
      }
      throw err;
    }
  }

  /**
   * Gives an address back when the tenant holding it was never finished: the
   * server stopped while it was being created, which would otherwise leave the
   * address taken for ever by a workspace nobody can sign in to.
   */
  private async reclaimIfAbandoned(slug: string): Promise<void> {
    const existing = await this.findBySlug(slug);
    if (!existing || existing.status !== "provisioning") return;
    if (Date.now() - existing.createdAt.getTime() < ABANDONED_AFTER_MS) return;

    const connection = await this.connections.find(existing.id);
    if (connection && !(await this.isOursToDrop(connection.dbName))) {
      this.log.error(
        { tenantId: existing.id, slug, dbName: connection.dbName },
        "an unfinished tenant's database holds tables Vyron did not create; it is left alone",
      );
      throw conflict("workspace_unavailable", "This address is not available. Choose another one.");
    }
    this.log.warn({ tenantId: existing.id, slug }, "removing a tenant whose creation was interrupted");
    await this.destroy(existing);
  }

  /** True when a database is missing, empty, or one that Vyron's own migrations created. */
  private async isOursToDrop(dbName: string): Promise<boolean> {
    const admin = await this.adminConnection();
    try {
      const [tables] = await admin.query<RowDataPacket[]>(
        "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?",
        [dbName],
      );
      return tables.length === 0 || tables.some((table) => table.name === "schema_migrations");
    } finally {
      await admin.end();
    }
  }

  private adminConnection() {
    const { host, port, user, password } = parseMysqlUrl(this.config.database.adminUrl);
    return mysql.createConnection({ host, port, user, password });
  }
}

/** Creates the platform database if it does not exist yet (development and tests). */
export const ensurePlatformDatabase = async (config: Pick<AppConfig, "database">): Promise<void> => {
  const { host, port, user, password } = parseMysqlUrl(config.database.adminUrl);
  const { database } = parseMysqlUrl(config.database.url);
  if (!database) throw new Error("DATABASE_URL must include a database name");
  const admin = await mysql.createConnection({ host, port, user, password });
  try {
    await admin.query(
      `CREATE DATABASE IF NOT EXISTS ${quoteIdentifier(database)} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`,
    );
  } finally {
    await admin.end();
  }
};

export const createPlatformHandle = (config: Pick<AppConfig, "database">) => {
  const endpoint = parseMysqlUrl(config.database.url);
  return createHandle({ ...endpoint, connectionLimit: 10 });
};
