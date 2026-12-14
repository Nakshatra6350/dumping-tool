import { mkdir } from "node:fs/promises";
import { workspaceUrl } from "@vyron/shared";
import { Redis } from "ioredis";
import { AuditService } from "./audit/service";
import { AuthService } from "./auth/service";
import { loadConfig, type AppConfig } from "./config";
import { LocalKeyProvider, type KeyProvider } from "./crypto/keys";
import { loadMigrations, runMigrations } from "./db/migrator";
import type { DbHandle } from "./db/mysql";
import { platformScope, type DataScope } from "./db/scope";
import { createLogger, type Logger } from "./logger";
import { Mailer } from "./mail/mailer";
import { SettingsService } from "./settings/service";
import { StorageService } from "./storage/service";
import { TenantConnections } from "./tenancy/connections";
import { TenantService, createPlatformHandle, ensurePlatformDatabase } from "./tenancy/tenants";

/**
 * Every server-side service, wired together once. The API (and, from milestone
 * 2, the workers) build one Core at startup and share it.
 */
export interface Core {
  config: AppConfig;
  log: Logger;
  /** The platform database: the list of workspaces and the platform owner's rules. */
  platform: DbHandle;
  /** The platform's own settings, bucket and audit trail. A workspace's are `tenants.scope(tenant)`. */
  platformScope: DataScope;
  keys: KeyProvider;
  tenants: TenantService;
  audit: AuditService;
  settings: SettingsService;
  storage: StorageService;
  mailer: Mailer;
  auth: AuthService;
  /** Shared Redis connection, opened on first use. */
  redis(): Redis;
  /**
   * Prepares the databases (migrations when enabled), local storage, and the
   * platform owner if the installation has none. Call once at startup.
   */
  init(): Promise<void>;
  close(): Promise<void>;
}

export const createCore = (config: AppConfig = loadConfig()): Core => {
  const log = createLogger(config);
  const keys = new LocalKeyProvider(config.masterKey);
  const platform = createPlatformHandle(config);
  const scope = platformScope(platform.db);
  const connections = new TenantConnections(config, platform.db, keys);
  const tenants = new TenantService(config, platform.db, connections, keys, log);
  const audit = new AuditService();
  const settings = new SettingsService(scope, tenants, audit);
  const storage = new StorageService({ config, platform: scope, tenants, keys, settings, audit });
  const mailer = new Mailer(config.mail, log);
  const auth = new AuthService({ config, platform: scope, tenants, audit, settings, mailer, log });

  let redis: Redis | null = null;

  return {
    config,
    log,
    platform,
    platformScope: scope,
    keys,
    tenants,
    audit,
    settings,
    storage,
    mailer,
    auth,

    redis() {
      if (!redis) {
        redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 2, enableOfflineQueue: true });
        redis.on("error", (err) => log.warn({ err: err.message }, "redis error"));
      }
      return redis;
    },

    async init() {
      // Migrations that have not run yet are applied now: first to the platform
      // database, then to every tenant database that is behind.
      if (config.autoMigrate) {
        await ensurePlatformDatabase(config);
        const result = await runMigrations(platform.pool, loadMigrations(config.migrationsDir, "platform"));
        if (result.applied.length) log.info({ applied: result.applied }, "platform database migrated");
        else log.debug({ at: result.current }, "platform database is up to date");
      }
      await audit.ensureHead(scope);
      await mkdir(config.storage.localDir, { recursive: true });
      if (config.autoMigrate) {
        const result = await tenants.migrateAll();
        for (const tenant of result.migrated) log.info(tenant, "tenant database migrated");
        if (result.failed.length) {
          log.error({ failed: result.failed }, "some tenant databases failed to migrate");
        } else {
          log.debug(
            { upToDate: result.upToDate, migrated: result.migrated.length },
            "tenant databases are up to date",
          );
        }
      }

      // Every start checks that the installation has its owner, and creates it
      // from the settings if it has not. Once it exists this does nothing.
      const owner = await auth.ensurePlatformOwner(config.platformOwner);
      if (owner.state === "created") {
        log.info(
          `Created the platform workspace ${workspaceUrl(config.appUrl, owner.tenant.slug)} (owner ${config.platformOwner?.email})`,
        );
      } else if (owner.state === "pending") {
        log.info("another server is creating the platform workspace");
      } else if (owner.state === "not_configured") {
        log.warn(
          "Vyron is not set up: this installation has no platform owner, so nobody can use it yet. " +
            "Set PLATFORM_WORKSPACE, PLATFORM_OWNER_EMAIL and PLATFORM_OWNER_PASSWORD and start again " +
            "(see docs/CONFIGURATION.md).",
        );
      }
    },

    async close() {
      storage.close();
      mailer.close();
      await connections.closeAll();
      await platform.pool.end().catch(() => {});
      if (redis) {
        redis.disconnect();
        redis = null;
      }
    },
  };
};
