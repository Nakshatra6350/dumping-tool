import { spawnSync } from "node:child_process";

/**
 * Writes the next migration files from the schema in src/db:
 *
 *   pnpm db:generate add_backups
 *
 * The name is required so that every migration says what it does. There are two
 * sets of migrations (platform and tenant); a file is written only for the set
 * whose schema actually changed. Review the SQL before committing it.
 */
const name = process.argv[2];

if (!name || !/^[a-z][a-z0-9_]{1,60}$/.test(name)) {
  console.error(
    [
      "Give the migration a short name that says what it does, in lower case with underscores:",
      "",
      "  pnpm db:generate add_backups",
      "",
    ].join("\n"),
  );
  process.exit(1);
}

for (const set of ["platform", "tenant"]) {
  console.log(`\n== ${set} ==`);
  // The name has been checked above, so it is safe to hand to a shell (needed on Windows).
  const result = spawnSync(
    "pnpm",
    ["exec", "drizzle-kit", "generate", `--config=drizzle.${set}.config.ts`, `--name=${name}`],
    { stdio: "inherit", shell: true },
  );
  if (result.status !== 0) process.exit(result.status ?? 1);
}
