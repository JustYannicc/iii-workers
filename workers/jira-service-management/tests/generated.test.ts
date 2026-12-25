// The files scripts/generate.ts writes are those it would write now: a contract per operation of
// Atlassian's documents, a handler per function that asks or refuses, iii-permissions.yaml, and
// this worker's part of agent-guard's default deny list.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import { test } from "vitest";

import {
  contractsText,
  denied,
  denyList,
  handlersText,
  indexText,
  permissionsText,
  skillText,
} from "../scripts/generate.ts";
import { functions } from "../src/api.ts";
import * as contracts from "../src/contracts.ts";
import { implementations } from "../src/functions.ts";
import { marks } from "../src/marks.ts";
import { TABLES } from "../src/service.ts";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf-8");
const FIX = "run pnpm --filter jira-service-management generate";
const WORKER = "jira-service-management";

test("a contract and, for whatever asks or refuses, a handler for every operation", async () => {
  assert.equal(read("src/contracts/generated.ts"), await contractsText(), FIX);
  assert.equal(read("src/generated-handlers.ts"), await handlersText(), FIX);
  const index = read("src/contracts.ts");
  assert.equal(index, indexText(index), FIX);
});

test("iii-permissions.yaml allows reads and what runs, and denies the rest first", () => {
  assert.equal(read("iii-permissions.yaml"), permissionsText(), FIX);
  const rules = permissionsText()
    .split("\n")
    .filter((line) => line.startsWith("  - "));
  const firstAllowed = rules.findIndex((rule) => !rule.includes('"!'));
  assert.deepEqual(
    rules.slice(1, firstAllowed),
    denied().map(({ glob }) => `  - "!${glob}"`)
  );
  assert.ok(rules.includes(`  - ${WORKER}::sites::list`));
  assert.ok(rules.includes(`  - ${WORKER}::api::subscribe`));
  assert.ok(!rules.includes(`  - ${WORKER}::requests::create`));
  assert.ok(!rules.includes(`  - ${WORKER}::api::create-customer-request`));
});

test("what administers, and a key read or tried out, is denied to agents in both lists", () => {
  assert.deepEqual(
    denyList().filter(({ glob }) => glob.startsWith(`${WORKER}::`)),
    denied(),
    FIX
  );
  const ids = denied().map(({ glob }) => glob);
  assert.equal(ids.length, 31);
  for (const id of [
    "ops::get-jec-channel",
    "ops::validate-stakeholder-comms-subscriber-token",
    "ops::send-jec-action",
    "portal-password::set",
  ]) {
    assert.ok(ids.includes(`${WORKER}::${id}`), id);
  }
  // Connect withholds the key, so no check of the answer finds it: the mark says it.
  assert.match(
    contracts.opsGetJecChannel.returnsCredential ?? "",
    /never for an agent/u
  );
});

const count = (is: (mark: (typeof marks)[string]) => boolean) =>
  Object.values(marks).filter(is).length;

test("every write is marked: it runs, asks or always refuses, and only a read has no mark", () => {
  const writes = functions.contracts.filter(
    ({ readOnly }) => readOnly !== true
  );
  assert.equal(writes.length, Object.keys(marks).length);
  assert.deepEqual(
    {
      administers: count(({ mark }) => mark === "administers"),
      asks: count((mark) => "asks" in mark),
      refuses: count((mark) => "refuses" in mark),
      runs: count((mark) => !("asks" in mark || "refuses" in mark)),
    },
    { administers: 28, asks: 101, refuses: 99, runs: 3 }
  );
  for (const { spec } of implementations) {
    assert.ok(
      spec.readOnly === true || spec.onBehalf !== undefined,
      `${spec.id} does not say what it does in a person's name`
    );
  }
});

test("skills/SKILL.md names every generated function in its catalog", () => {
  const skill = read("skills/SKILL.md");
  assert.equal(skill, skillText(skill), FIX);
  assert.ok(skill.split("\n").length <= 120);
});

test("an address Atlassian keeps for itself is left out, the public one of the same operation id is not", () => {
  const addresses = TABLES.flatMap(({ operations }) =>
    operations.map((each) => `${each.method} ${each.path}`)
  );
  assert.deepEqual(
    addresses.filter((each) => each.includes("skip-permission-check")),
    []
  );
  for (const each of ["customer", "servicedesk/{serviceDeskId}/customer"]) {
    assert.ok(addresses.includes(`POST /rest/servicedeskapi/${each}`), each);
  }
});
