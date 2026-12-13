// Vitest for this package's own tests. It installs on its own, so it has its own config: ui-sdk's
// pinned packages (upstream/) and the example run their own Vitest from their own folders.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/*.test.ts"],
    isolate: true,
    pool: "forks",
  },
});
