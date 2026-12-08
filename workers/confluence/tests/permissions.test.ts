// iii-permissions.yaml lists exactly the reads the worker serves, as scripts/permissions.ts writes
// it; run `pnpm --filter confluence permissions` after the functions change.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { permissionsYaml } from "../scripts/permissions.ts";

await test("iii-permissions.yaml is what scripts/permissions.ts writes", () => {
  const written = readFileSync(
    new URL("../iii-permissions.yaml", import.meta.url),
    "utf-8"
  );
  assert.equal(written, permissionsYaml());
  const rules = written.split("\n").filter((line) => line.startsWith("  - "));
  assert.equal(rules[0], '  - "!confluence::on-config-change"');
  for (const read of [
    "confluence::pages::get",
    "confluence::inline-comments::list",
    "confluence::api::get-page-by-id",
    "confluence::api-v1::search-by-cql",
  ]) {
    assert.ok(rules.includes(`  - ${read}`), read);
  }
  for (const write of [
    "confluence::pages::create",
    "confluence::inline-comments::resolve",
    "confluence::api::delete-page",
    "confluence::api-v1::move-page",
  ]) {
    assert.ok(!rules.includes(`  - ${write}`), write);
  }
});
