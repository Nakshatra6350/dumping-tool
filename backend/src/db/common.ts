import type { S3PublicConfig } from "@vyron/shared";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  datetime,
  index,
  json,
  mysqlEnum,
  mysqlTable,
  text,
  varchar,
} from "drizzle-orm/mysql-core";

/**
 * Column helpers, and the tables that exist in BOTH kinds of database.
 *
 * Settings, storage targets and an audit trail are kept twice over: once for
 * the platform as a whole (in the platform database, as `platform_settings`,
 * `platform_storage` and `platform_audit_log`) and once for each workspace (in
 * that workspace's own database, as `settings`, `storage_targets` and
 * `audit_log`). The columns are identical, so each shape is defined here once
 * and given its name by the schema that uses it. See db/scope.ts for how the
 * services are told which set to work on.
 */

export const idColumn = (name: string) => char(name, { length: 26 });

/** UTC timestamps with millisecond precision. */
export const timestampColumn = (name: string) => datetime(name, { mode: "date", fsp: 3 });

export const NOW = sql`CURRENT_TIMESTAMP(3)`;

/**
 * Append-only, hash-chained audit trail. `seq` is assigned by the application
 * under a row lock on the chain head, so the chain has no gaps and every
 * entry's hash covers the previous one (see audit/service.ts).
 *
 * The actor is copied in as text (`actor_label`, usually an email) rather than
 * linked to an account, so an entry still says who acted after that account is
 * gone, and so the platform's trail can name people whose accounts live in a
 * workspace's database.
 */
export const defineAuditLog = (name: string) =>
  mysqlTable(
    name,
    {
      seq: bigint("seq", { mode: "number", unsigned: true }).primaryKey(),
      id: idColumn("id").notNull(),
      ts: timestampColumn("ts").notNull(),
      /** user = a signed-in person, system = automation, platform = the platform owner acting on a workspace */
      actorType: varchar("actor_type", { length: 16 }).notNull(),
      actorId: idColumn("actor_id"),
      actorLabel: varchar("actor_label", { length: 255 }),
      action: varchar("action", { length: 96 }).notNull(),
      targetType: varchar("target_type", { length: 48 }),
      targetId: varchar("target_id", { length: 96 }),
      ip: varchar("ip", { length: 45 }),
      userAgent: varchar("user_agent", { length: 255 }),
      requestId: varchar("request_id", { length: 40 }),
      metadata: json("metadata").$type<Record<string, unknown> | null>(),
      prevHash: char("prev_hash", { length: 64 }).notNull(),
      hash: char("hash", { length: 64 }).notNull(),
    },
    (t) => [index(`idx_${name}_ts`).on(t.ts), index(`idx_${name}_action`).on(t.action)],
  );

/** One row ("main") holding the tip of an audit chain. Locked while appending. */
export const defineAuditHeads = (name: string) =>
  mysqlTable(name, {
    scope: varchar("scope", { length: 16 }).primaryKey(),
    lastSeq: bigint("last_seq", { mode: "number", unsigned: true }).notNull(),
    lastHash: char("last_hash", { length: 64 }).notNull(),
  });

/**
 * S3 buckets that backups can be written to. Secrets are encrypted before they
 * are stored.
 *
 * A target is never deleted while backups may still live in it: changing the
 * bucket retires the old row (still readable) and creates a new one.
 */
export const defineStorageTargets = (name: string) =>
  mysqlTable(name, {
    id: idColumn("id").primaryKey(),
    kind: varchar("kind", { length: 16 }).notNull(),
    status: mysqlEnum("status", ["active", "retired"]).notNull().default("active"),
    config: json("config").$type<S3PublicConfig>().notNull(),
    secretsEnc: text("secrets_enc").notNull(),
    /** Last four characters of the access key ID, to recognise which key is saved. */
    accessKeyIdHint: varchar("access_key_id_hint", { length: 8 }).notNull(),
    lastCheckAt: timestampColumn("last_check_at"),
    lastCheckOk: boolean("last_check_ok"),
    lastCheckDetail: varchar("last_check_detail", { length: 500 }),
    createdBy: idColumn("created_by"),
    createdAt: timestampColumn("created_at").notNull().default(NOW),
    updatedAt: timestampColumn("updated_at").notNull().default(NOW),
  });

/** Key/value configuration. The keys are declared in shared/src/settings.ts. */
export const defineSettings = (name: string) =>
  mysqlTable(name, {
    key: varchar("key", { length: 128 }).primaryKey(),
    value: json("value").$type<unknown>().notNull(),
    updatedBy: idColumn("updated_by"),
    updatedAt: timestampColumn("updated_at").notNull().default(NOW),
  });

export type AuditLogTable = ReturnType<typeof defineAuditLog>;
export type AuditHeadsTable = ReturnType<typeof defineAuditHeads>;
export type StorageTargetsTable = ReturnType<typeof defineStorageTargets>;
export type SettingsTable = ReturnType<typeof defineSettings>;
