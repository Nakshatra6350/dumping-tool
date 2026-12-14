import { index, mysqlTable, uniqueIndex, varchar } from "drizzle-orm/mysql-core";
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
 * A workspace's own database. One per workspace, isolated from every other by
 * a separate MySQL database AND a separate MySQL user.
 *
 * Everything that belongs to the workspace is here: its people and their
 * sessions, its settings, its storage targets and its audit trail. Connections,
 * jobs, backups and restores are added here in milestone 2.
 */

/**
 * The people of this workspace. An account belongs to exactly one workspace, so
 * the role is simply a column: there is no separate membership table.
 */
export const users = mysqlTable(
  "users",
  {
    id: idColumn("id").primaryKey(),
    email: varchar("email", { length: 255 }).notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    passwordHash: varchar("password_hash", { length: 255 }).notNull(),
    /** owner, admin, operator, auditor or viewer (see shared/src/permissions.ts). */
    role: varchar("role", { length: 32 }).notNull(),
    locale: varchar("locale", { length: 10 }).notNull().default("en"),
    timezone: varchar("timezone", { length: 64 }).notNull().default("UTC"),
    emailVerifiedAt: timestampColumn("email_verified_at"),
    lastLoginAt: timestampColumn("last_login_at"),
    createdAt: timestampColumn("created_at").notNull().default(NOW),
    updatedAt: timestampColumn("updated_at").notNull().default(NOW),
  },
  (t) => [uniqueIndex("uq_users_email").on(t.email)],
);

/** Server-side sessions. Only a hash of the cookie token is stored. */
export const sessions = mysqlTable(
  "sessions",
  {
    id: idColumn("id").primaryKey(),
    tokenHash: varchar("token_hash", { length: 64 }).notNull(),
    userId: idColumn("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ip: varchar("ip", { length: 45 }),
    userAgent: varchar("user_agent", { length: 255 }),
    createdAt: timestampColumn("created_at").notNull().default(NOW),
    lastSeenAt: timestampColumn("last_seen_at").notNull().default(NOW),
    expiresAt: timestampColumn("expires_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_sessions_token").on(t.tokenHash),
    index("idx_sessions_user").on(t.userId),
    index("idx_sessions_expires").on(t.expiresAt),
  ],
);

/** The values this workspace's admin chose. */
export const settings = defineSettings("settings");

/** This workspace's own S3 bucket. */
export const storageTargets = defineStorageTargets("storage_targets");

/** Everything that happened in this workspace. */
export const auditLog = defineAuditLog("audit_log");
export const auditHeads = defineAuditHeads("audit_heads");
