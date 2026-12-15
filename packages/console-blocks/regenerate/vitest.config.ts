// Vitest for the regeneration test. This folder installs on its own, so it has a config of its own.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/*.test.ts"],
    isolate: true,
    pool: "forks",
    // The CLI runs once in the test and takes a few seconds; the repository's one ceiling.
    testTimeout: 30_000,
  },
});
