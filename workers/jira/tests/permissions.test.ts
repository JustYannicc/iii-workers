// iii-permissions.yaml lists exactly the reads the worker serves, as scripts/permissions.ts writes
// it; run `pnpm --filter jira permissions` after the functions change.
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
  assert.equal(rules[0], '  - "!jira::on-config-change"');
  assert.ok(rules.includes("  - jira::api::get-issue"));
  assert.ok(rules.includes("  - jira::worklogs::list"));
  assert.ok(!rules.includes("  - jira::api::delete-issue"));
  assert.ok(!rules.includes("  - jira::worklogs::add"));
});
