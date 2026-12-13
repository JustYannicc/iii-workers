// Vitest for the example's tests. It installs on its own, so it has a config of its own: the `@/`
// paths come from tsconfig.json, and tests/setup.ts puts a jsdom window in place before React
// loads, in each test file's own process.
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    include: ["tests/*.test.ts", "tests/*.test.tsx"],
    isolate: true,
    pool: "forks",
    setupFiles: ["tests/setup.ts"],
  },
});
