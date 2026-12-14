import { defineConfig } from "drizzle-kit";

// Generates SQL migrations applied to EVERY tenant database:
//   pnpm db:generate <name>
export default defineConfig({
  dialect: "mysql",
  schema: "./src/db/tenant/schema.ts",
  out: "./migrations/tenant",
});
