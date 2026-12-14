import type { AuditHeadsTable, AuditLogTable, SettingsTable, StorageTargetsTable } from "./common";
import type { Db } from "./mysql";
import { platformAuditHeads, platformAuditLog, platformSettings, platformStorage } from "./platform/schema";
import { auditHeads, auditLog, settings, storageTargets } from "./tenant/schema";

/**
 * One place where settings, storage targets and an audit trail are kept: either
 * the platform as a whole, or one workspace.
 *
 * The audit, settings and storage services do the same work for both. A
 * DataScope tells them where: which database, and what the tables are called
 * there. Nothing else in the code needs to know the two sets of names.
 */
export interface DataScope {
  db: Db;
  tables: {
    settings: SettingsTable;
    storageTargets: StorageTargetsTable;
    auditLog: AuditLogTable;
    auditHeads: AuditHeadsTable;
  };
}

/** The platform's own settings, bucket and audit trail, in the platform database. */
export const platformScope = (db: Db): DataScope => ({
  db,
  tables: {
    settings: platformSettings,
    storageTargets: platformStorage,
    auditLog: platformAuditLog,
    auditHeads: platformAuditHeads,
  },
});

/** One workspace's settings, bucket and audit trail, in that workspace's database. */
export const tenantScope = (db: Db): DataScope => ({
  db,
  tables: { settings, storageTargets, auditLog, auditHeads },
});
