import { workspaceUrl } from "@vyron/shared";
import { loadConfig } from "../config";
import { assertSafeToReset, resetDevelopmentData } from "../dev/reset";
import { parseMysqlUrl } from "../db/mysql";

/**
 * Wipes local development data and starts again from an empty platform:
 *
 *   pnpm db:reset
 *
 * The platform workspace and its owner are created again from the settings in
 * .env. It refuses to run in production or against a database that is not on
 * this machine.
 */
const main = async () => {
  const config = { ...loadConfig(), logLevel: "warn" };
  assertSafeToReset(config);

  const { host, port, database } = parseMysqlUrl(config.database.url);
  console.log(`Resetting Vyron development data on ${host}:${port} (${database})...`);

  const summary = await resetDevelopmentData(config);

  console.log(
    [
      "",
      "Done. Removed:",
      `  workspace databases   ${summary.tenantDatabases}`,
      `  MySQL users           ${summary.mysqlUsers}`,
      `  local storage items   ${summary.storageEntries}`,
      `  sign-in counters      ${summary.rateLimitKeys}`,
      "",
      "The platform database is up to date.",
      summary.platformWorkspace
        ? `Your platform workspace was created again: ${workspaceUrl(config.appUrl, summary.platformWorkspace)}\n` +
          `Sign in as ${config.platformOwner?.email} with PLATFORM_OWNER_PASSWORD from .env.`
        : "No platform owner is set in .env (PLATFORM_WORKSPACE, PLATFORM_OWNER_EMAIL, PLATFORM_OWNER_PASSWORD),\n" +
          "so Vyron will say it is not set up yet.",
      "If `pnpm dev` is running, restart it: it is still connected to the old databases.",
      "",
    ].join("\n"),
  );
};

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
