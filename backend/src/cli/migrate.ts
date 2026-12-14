import { loadConfig } from "../config";
import { createCore } from "../core";
import { loadMigrations, runMigrations } from "../db/migrator";
import { ensurePlatformDatabase } from "../tenancy/tenants";

/**
 * Applies the migrations that have not run yet, to the platform database and
 * to every tenant database:
 *
 *   pnpm db:migrate
 *
 * The API does the same thing by itself at start-up (unless AUTO_MIGRATE=false),
 * so this is for deployments that prefer a separate step, and for seeing
 * exactly what was applied.
 */
const main = async () => {
  const config = { ...loadConfig(), logLevel: "warn" };
  const core = createCore(config);
  try {
    await ensurePlatformDatabase(config);
    const platform = await runMigrations(
      core.platform.pool,
      loadMigrations(config.migrationsDir, "platform"),
    );
    await core.audit.ensureHead(core.platformScope);
    const tenants = await core.tenants.migrateAll();

    console.log("Platform database");
    console.log(
      platform.applied.length
        ? platform.applied.map((name) => `  applied  ${name}`).join("\n")
        : `  up to date (at ${platform.current ?? "nothing"})`,
    );

    console.log("\nTenant databases");
    console.log(`  already up to date  ${tenants.upToDate}`);
    for (const tenant of tenants.migrated) {
      console.log(`  migrated  ${tenant.name}: ${tenant.applied.join(", ") || "(version recorded)"}`);
    }
    for (const tenant of tenants.failed) {
      console.log(`  FAILED    ${tenant.name}: ${tenant.error}`);
    }
    if (tenants.failed.length) process.exitCode = 1;
  } finally {
    await core.close();
  }
};

main().catch((err) => {
  console.error("Migration failed:", (err as Error).message);
  process.exit(1);
});
