import { loadConfig } from "../config";
import { createCore } from "../core";
import { appliedMigrations, loadMigrations } from "../db/migrator";
import { parseMysqlUrl } from "../db/mysql";

/**
 * Shows which migrations every database has had, without changing anything:
 *
 *   pnpm db:status
 */
const when = (date: Date | null | undefined): string =>
  date ? date.toISOString().replace("T", " ").slice(0, 19) + " UTC" : "";

const main = async () => {
  const config = { ...loadConfig(), logLevel: "warn" };
  const core = createCore(config);
  try {
    const { database } = parseMysqlUrl(config.database.url);
    const platformFiles = loadMigrations(config.migrationsDir, "platform");
    const tenantFiles = loadMigrations(config.migrationsDir, "tenant");
    const latestTenant = tenantFiles.at(-1)?.name ?? null;

    const applied = new Map((await appliedMigrations(core.platform.pool)).map((m) => [m.name, m]));
    console.log(`Platform database: ${database}`);
    for (const file of platformFiles) {
      const row = applied.get(file.name);
      console.log(`  ${file.name.padEnd(40)} ${row ? `applied ${when(row.appliedAt)}` : "PENDING"}`);
    }

    const tenants = (await core.tenants.list()).filter((t) => t.status !== "deleted");
    console.log(`\nTenant databases: ${tenants.length} (newest migration: ${latestTenant ?? "none"})`);
    for (const tenant of tenants) {
      const { dbName } = await core.tenants.connection(tenant);
      const index = tenantFiles.findIndex((file) => file.name === tenant.schemaVersion);
      const behind = tenant.schemaVersion === latestTenant ? 0 : tenantFiles.length - 1 - index;
      const state = behind === 0 ? "up to date" : `BEHIND by ${behind}`;
      console.log(
        `  ${dbName.padEnd(36)} ${(tenant.schemaVersion ?? "none").padEnd(28)} ${state.padEnd(14)} ${tenant.name}`,
      );
    }
    console.log(
      "\nEach database also holds its own record: SELECT * FROM schema_migrations; (see docs/DATABASE.md)",
    );
  } finally {
    await core.close();
  }
};

main().catch((err) => {
  const message = (err as Error).message;
  console.error(
    /Unknown database|ER_BAD_DB_ERROR|doesn't exist/i.test(message)
      ? "The platform database has not been created yet. Start the app (pnpm dev) or run pnpm db:migrate."
      : message,
  );
  process.exit(1);
});
