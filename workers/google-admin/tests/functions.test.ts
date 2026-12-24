// Every function once against a stand-in for connect, in Google's documented shapes: the request
// it sends and the answer it makes. No engine, no connect, no Google.
import assert from "node:assert/strict";

import { test } from "vitest";

import * as admin from "../src/contracts.ts";
import { plannedContracts } from "../src/planned.ts";
import { check } from "./cases/case.ts";
import { devices } from "./cases/devices.ts";
import { neverCases } from "./cases/never.ts";
import { people } from "./cases/people.ts";
import { reports } from "./cases/reports.ts";
import { workspace } from "./cases/workspace.ts";

const cases = [...people, ...workspace, ...devices, ...reports];

for (const each of cases) {
  test(each.contract.id, async () => {
    await check(each);
  });
}

test("every function the worker offers has a case here, or is planned or never done", () => {
  const offered = Object.values(admin)
    .flatMap((value) =>
      typeof value === "object" &&
      value !== null &&
      "id" in value &&
      typeof value.id === "string" &&
      value.id.startsWith("google-admin::") &&
      !value.id.endsWith("::describe")
        ? [value.id]
        : []
    )
    .toSorted();
  assert.deepEqual(
    [
      ...cases.map((each) => each.contract.id),
      ...neverCases.map((each) => each.contract.id),
      ...plannedContracts.map((contract) => contract.id),
    ].toSorted(),
    offered
  );
});
