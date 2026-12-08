// The skill's catalog of generated functions is current: what
// `node packages/atlassian/scripts/catalog.ts workers/jira/skills/SKILL.md 40 jira jiraSoftware`
// writes, then formatted (pnpm fix sets the markers apart with blank lines).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { CATALOG_END, CATALOG_START, withCatalog } from "atlassian";
import { tables } from "atlassian/tables";

const LINES = 40;

// The formatter puts a blank line after the start marker and before the end marker.
const unformatted = (skill: string) =>
  skill
    .replace(`${CATALOG_START}\n\n`, `${CATALOG_START}\n`)
    .replace(`\n\n${CATALOG_END}`, `\n${CATALOG_END}`);

await test("skills/SKILL.md lists every generated function, as the catalog script writes it", () => {
  const skill = unformatted(
    readFileSync(new URL("../skills/SKILL.md", import.meta.url), "utf-8")
  );
  assert.ok(skill.includes(CATALOG_START), "the skill has the catalog markers");
  assert.equal(
    withCatalog(skill, [tables.jira, tables.jiraSoftware], LINES),
    skill
  );
  assert.ok(skill.split("\n").length <= 120, "the skill keeps under 120 lines");
});
