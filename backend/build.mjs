// Builds the backend for production:  pnpm --filter @vyron/backend build
//
// Output goes to dist/. It is plain JavaScript that runs with `node`, with no
// TypeScript tooling needed on the server:
//
//   dist/server.js        the API               node dist/server.js
//   dist/cli/migrate.js   apply migrations      node dist/cli/migrate.js
//   dist/cli/status.js    show migrations       node dist/cli/status.js
//
// Our own code (including shared/) is bundled into those files. Everything in
// "dependencies" is left as a normal import and comes from node_modules.
import { readFileSync, rmSync } from "node:fs";
import { build } from "esbuild";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const external = Object.keys(pkg.dependencies).filter((name) => !name.startsWith("@vyron/"));

rmSync(new URL("./dist", import.meta.url), { recursive: true, force: true });

await build({
  entryPoints: {
    server: "src/api/server.ts",
    "cli/migrate": "src/cli/migrate.ts",
    "cli/status": "src/cli/status.ts",
  },
  outdir: "dist",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external,
  sourcemap: true,
  logLevel: "info",
});
