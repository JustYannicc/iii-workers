import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";

import { test } from "vitest";

test("pages open Connections in the workspace", () => {
  const cwd = new URL("../../../", import.meta.url);
  const sources = globSync(
    [
      "workers/*/ui/**/*.{ts,tsx,js,jsx,mjs}",
      "packages/*/src/**/*.{tsx,jsx}",
      "packages/*ui*/src/**/*.{ts,js,mjs}",
      "packages/console-blocks/src/**/*.{ts,js,mjs}",
    ],
    { cwd, exclude: ["**/dist/**", "**/node_modules/**"] }
  );
  assert.ok(sources.includes("workers/connect/ui/page.tsx"));
  assert.ok(sources.includes("packages/iii-effect-ui/src/settings-form.tsx"));
  for (const path of sources) {
    const source = readFileSync(new URL(path, cwd), "utf-8");
    assert.doesNotMatch(
      source,
      /["'`](?:#)?\/connect(?:["'`?#])|#\/worker\/connect\/connect-accounts|\bAll accounts\b/iu,
      path
    );
  }
});
