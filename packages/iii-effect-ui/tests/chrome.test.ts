import assert from "node:assert/strict";
import path from "node:path";

import { test } from "vitest";

import { installedChrome } from "./chrome.ts";

test("a missing Chrome executable fails before launch with the path and remedy", () => {
  const missing = path.join(import.meta.dirname, "no-such-chrome");
  assert.throws(
    () => installedChrome(missing),
    /Chrome is missing.*no-such-chrome.*CHROME_PATH/u
  );
  assert.throws(
    () => installedChrome(import.meta.dirname),
    /CHROME_PATH.*executable/u
  );
});
