import path from "node:path";

import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

import shared from "../../vitest.config.ts";
import { installedChrome } from "./tests/chrome.ts";

export default defineConfig({
  ...shared,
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
