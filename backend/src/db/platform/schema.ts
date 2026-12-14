import {
  boolean,
  json,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  text,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";
import {
  NOW,
  defineAuditHeads,
  defineAuditLog,
  defineSettings,
  defineStorageTargets,
  idColumn,
  timestampColumn,
} from "../common";

/**
 * The platform database: the list of workspaces, how to reach each one's own
 * database, and the rules the platform owner sets for all of them.
 *
 * It holds NO accounts, sessions or workspace data. Everything that belongs to
 * a workspace, its people included, lives in that workspace's own database
 * (see ../tenant/schema.ts). Deleting a workspace's database and its two rows
 * here removes every trace of it.
 */

/**
 * The list of workspaces. `slug` is the workspace's address (acme in
 * acme.vyrondb.dev) and what every request names it by.
 */
export const tenants = mysqlTable(
  "tenants",
  {
    id: idColumn("id").primaryKey(),
    slug: varchar("slug", { length: 63 }).notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    status: mysqlEnum("status", ["provisioning", "active", "suspended", "pending_deletion", "deleted"])
      .notNull()
      .default("provisioning"),
    plan: varchar("plan", { length: 32 }).notNull().default("free"),
    /**
     * TRUE for the one workspace that runs the installation: its owners are the
     * platform owners. The server creates it at start-up from its settings, and
     * nothing else can (see AuthService.ensurePlatformOwner). NULL, never FALSE,
     * for every other workspace, so that the unique index allows exactly one TRUE.
     */
    isPlatform: boolean("is_platform"),
    /**
     * The newest migration applied to this workspace's database, e.g.
     * "0000_initial". The full record is the `schema_migrations` table inside that
     * database; this copy lets start-up find the workspaces that are behind
     * without opening each one.
     */
    schemaVersion: varchar("schema_version", { length: 191 }),
    migratedAt: timestampColumn("migrated_at"),
    suspendedAt: timestampColumn("suspended_at"),
    suspendedReason: varchar("suspended_reason", { length: 255 }),
    createdAt: timestampColumn("created_at").notNull().default(NOW),
    updatedAt: timestampColumn("updated_at").notNull().default(NOW),
  },
  (t) => [uniqueIndex("uq_tenants_slug").on(t.slug), uniqueIndex("uq_tenants_platform").on(t.isPlatform)],
);

/**
 * How to reach and unlock each workspace's database: one row per workspace.
 * Every workspace has its own MySQL database AND its own MySQL user, so one
 * workspace's credentials can never read another's tables.
 *
 * Both secrets are stored wrapped by the master key, never in the clear.
 */
export const tenantConnections = mysqlTable(
  "tenant_connections",
  {
    tenantId: idColumn("tenant_id")
      .primaryKey()
      .references(() => tenants.id, { onDelete: "cascade" }),
    dbName: varchar("db_name", { length: 64 }).notNull(),
    dbUser: varchar("db_user", { length: 32 }).notNull(),
    /** The password of that MySQL user. */
    dbPasswordEnc: text("db_password_enc").notNull(),
    /** The workspace's data key, which encrypts the secrets kept in its own database. */
    dataKeyEnc: text("data_key_enc").notNull(),
    createdAt: timestampColumn("created_at").notNull().default(NOW),
    updatedAt: timestampColumn("updated_at").notNull().default(NOW),
  },
  (t) => [uniqueIndex("uq_tenant_connections_db_name").on(t.dbName)],
);

/**
 * Values the platform owner pinned for one specific workspace. A pinned value
 * wins over whatever the workspace's admin chose, and the workspace cannot
 * change it.
 */
export const tenantOverrides = mysqlTable(
  "tenant_overrides",
  {
    tenantId: idColumn("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    key: varchar("key", { length: 128 }).notNull(),
    value: json("value").$type<unknown>().notNull(),
    updatedBy: idColumn("updated_by"),
    updatedAt: timestampColumn("updated_at").notNull().default(NOW),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.key] })],
);

/** The rules for all workspaces: the platform-wide value of each setting. */
export const platformSettings = defineSettings("platform_settings");

/** The platform's own S3 bucket, used by workspaces that store backups in "Platform S3". */
export const platformStorage = defineStorageTargets("platform_storage");

/** What the platform owner did, and which workspaces were created. */
export const platformAuditLog = defineAuditLog("platform_audit_log");
export const platformAuditHeads = defineAuditHeads("platform_audit_heads");
