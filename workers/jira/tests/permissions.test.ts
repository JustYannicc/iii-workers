// iii-permissions.yaml and agent-guard's default deny list say what src/marks.ts says, as
// scripts/permissions.ts and scripts/deny.ts write them; run `pnpm --filter jira permissions` and
// `pnpm --filter jira deny` after the marks or the functions change.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { test } from "vitest";

import { denied, denyList, listed } from "../scripts/deny.ts";
import { permissionsYaml } from "../scripts/permissions.ts";
import { issueChanged, onAccountRemoved } from "../src/contracts/events.ts";
import { lookForItemChanges } from "../src/contracts/items-change.ts";
import { changeItem, listClicks } from "../src/contracts/items-click.ts";
import { lookAtIssues } from "../src/contracts/watch.ts";

test("iii-permissions.yaml is what scripts/permissions.ts writes", () => {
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
  assert.ok(!rules.includes("  - jira::items::clicks"));
});

test("whatever decides who may do what is denied to agents twice, before anything is allowed", () => {
  const rules = permissionsYaml()
    .split("\n")
    .filter((line) => line.startsWith("  - "));
  const firstAllowed = rules.findIndex((rule) => !rule.includes('"!'));
  const ours = denied();
  // Before them what runs by itself: the settings hook, what deletes an event's places and the polls. Then
  // the person's own click on a page, and what was changed by it.
  // The event has no rule: a deny would keep a chat from observing it, and it is private.
  const byItself = [
    "jira::on-config-change",
    onAccountRemoved.id,
    `${issueChanged.id}::poll`,
    lookAtIssues.id,
    lookForItemChanges.id,
    changeItem.id,
    listClicks.id,
  ];
  assert.deepEqual(
    rules.slice(0, firstAllowed),
    [...byItself, ...ours.map(({ glob }) => glob)].map((id) => `  - "!${id}"`)
  );
  assert.deepEqual(
    denyList().filter(({ glob }) => glob.startsWith("jira::")),
    listed()
  );
});
