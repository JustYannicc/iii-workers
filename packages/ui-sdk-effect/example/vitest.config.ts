import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "happy-dom",
    setupFiles: ["../upstream/packages/effect/test/setup.ts"],
    include: ["tests/**/*.test.ts"],
  },
});
