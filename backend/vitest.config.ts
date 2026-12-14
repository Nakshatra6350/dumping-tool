import { defineConfig } from "vitest/config";

// Unit tests: no external services needed.
// Files named *.int.test.ts need the local stack and run with `pnpm test:int`.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    exclude: ["src/**/*.int.test.ts", "node_modules/**"],
  },
});
