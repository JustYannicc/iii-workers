import path from "node:path";

import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

import shared from "../../vitest.config.ts";
import { installedChrome } from "./tests/chrome.ts";

export default defineConfig({
  ...shared,
  // The pages' own packages, found before the first test: one found while they run reloads it.
  optimizeDeps: {
    entries: [
      "browser/*.test.tsx",
      "../../workers/*/ui/page.tsx",
      "../../workers/*/ui/src/**/*.tsx",
      "../console-blocks/src/**/*.tsx",
    ],
  },
  resolve: {
    alias: [
      {
        find: /^@iii-dev\/console-ui$/u,
        replacement: path.join(import.meta.dirname, "browser/console.tsx"),
      },
    ],
    dedupe: ["react", "react-dom"],
  },
  test: {
    ...shared.test,
    include: ["browser/*.test.tsx"],
    browser: {
      enabled: true,
      headless: true,
      instances: [{ browser: "chromium" }],
      provider: playwright({
        launchOptions: { executablePath: installedChrome() },
      }),
    },
  },
});
