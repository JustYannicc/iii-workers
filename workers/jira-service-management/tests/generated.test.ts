// The files scripts/generate.ts writes are those it would write now: a contract per operation of
// Atlassian's document, and every read in iii-permissions.yaml.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  contractsText,
  indexText,
  permissionsText,
  readsOf,
  skillText,
} from "../scripts/generate.ts";
import * as contracts from "../src/contracts.ts";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf-8");
const FIX = "run pnpm --filter jira-service-management generate";

await test("src/contracts/api.ts holds a contract for every operation", () => {
  assert.equal(read("src/contracts/api.ts"), contractsText(), FIX);
  const index = read("src/contracts.ts");
  assert.equal(index, indexText(index), FIX);
});

await test("iii-permissions.yaml lists every read, and nothing that writes", () => {
  const { reads, generatedReads } = readsOf(contracts);
  assert.equal(
    read("iii-permissions.yaml"),
    permissionsText(reads, generatedReads),
    FIX
  );
  assert.ok(reads.includes("jira-service-management::sites::list"));
  assert.ok(!reads.includes("jira-service-management::requests::create"));
  assert.ok(
    !generatedReads.includes(
      "jira-service-management::api::create-customer-request"
    )
  );
});

await test("skills/SKILL.md names every generated function in its catalog", () => {
  const skill = read("skills/SKILL.md");
  assert.equal(skill, skillText(skill), FIX);
  assert.ok(skill.split("\n").length <= 120);
});
