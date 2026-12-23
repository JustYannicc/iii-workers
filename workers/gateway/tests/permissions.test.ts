import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { test } from "vitest";
import { parse } from "yaml";

import { expectedRegistrations } from "../../../scripts/registration.ts";
import { isRecord, matches, ruleOf } from "../../../scripts/worker-shape.ts";
import { teamTools, teamUsage } from "../src/contracts.ts";
import { teamHealth, teamPool } from "../src/team/panels-contract.ts";

test("agent permissions name every personal and team gateway function", async () => {
  // The bundle check reads all exported contracts, including the team panels,
  // and adds the functions generated for connections, settings and the page.
  const dir = path.resolve(import.meta.dirname, "..");
  const ids = await expectedRegistrations("gateway", dir, {
    GATEWAY_MANAGED_CONSOLE: "1",
  });
  const policy: unknown = parse(
    await readFile(path.join(dir, "iii-permissions.yaml"), "utf-8")
  );
  assert.ok(isRecord(policy) && Array.isArray(policy.rules));
  const rules = policy.rules.map(ruleOf);
  const named = new Set(rules.map((rule) => rule?.pattern));
  assert.deepEqual(
    ids.filter((id) => !named.has(id)),
    []
  );

  // The first matching rule wins, even if a later rule names the function explicitly.
  for (const panel of [teamHealth, teamPool, teamTools, teamUsage]) {
    const first = rules.find(
      (rule) => rule !== undefined && matches(rule.pattern, panel.id)
    );
    assert.equal(first?.deny, true, panel.id);
  }
});
