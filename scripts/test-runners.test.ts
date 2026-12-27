// Which runner takes a test file, as `pnpm check:runners` reads it from a package's test script.
import assert from "node:assert/strict";

import { test } from "vitest";

import { runnersFor, runnersOf } from "./test-runners.ts";

test("each test file has one runner, read from the package's test script", () => {
  const node = runnersOf('node --test "tests/*.test.ts"');
  const vitest = runnersOf("vitest run --config ../../vitest.config.ts");
  const both = runnersOf(
    'vitest run --config ../../vitest.config.ts && node --test "tests/*.test.ts"'
  );
  assert.deepEqual(runnersFor(node, "tests/a.test.ts"), ["node --test"]);
  assert.deepEqual(runnersFor(node, "tests/deeper/a.test.ts"), []);
  assert.deepEqual(runnersFor(vitest, "tests/deeper/a.test.ts"), ["vitest"]);
  assert.deepEqual(runnersFor(both, "tests/a.test.ts"), [
    "vitest",
    "node --test",
  ]);
  assert.deepEqual(runnersFor(runnersOf("vitest run"), "src/a.test.tsx"), [
    "vitest",
  ]);
});

test("the browser config owns its files only while the package runs it, and only once", () => {
  const folder = "packages/iii-effect-ui";
  const browser = "vitest run --config vitest.browser.config.ts";
  const unit = "vitest run --config ../../vitest.config.ts";
  const file = "browser/page-scroll.test.tsx";
  const both = runnersOf(`${unit} && ${browser}`, folder);
  const name = "vitest (vitest.browser.config.ts)";
  assert.deepEqual(runnersFor(both, file), [name]);
  assert.deepEqual(runnersFor(both, "tests/page-scroll.test.ts"), ["vitest"]);
  assert.deepEqual(runnersFor(runnersOf(unit, folder), file), []);
  assert.deepEqual(
    runnersFor(runnersOf(`${browser} && ${browser}`, folder), file),
    [name, name]
  );
});
