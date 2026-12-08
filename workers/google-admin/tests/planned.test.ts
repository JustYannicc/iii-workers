// What the Admin SDK does not reach: each function refuses with NotOffered, naming the capability
// and its planned route, and sends nothing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { Predicate } from "effect";
import { call } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import {
  listLicenses,
  NotOffered,
  startDataMigration,
  updateGroupSettings,
} from "../src/contracts.ts";
import { plannedContracts, plannedRoutes } from "../src/planned.ts";
import { served } from "../src/served.ts";
import { plannedCases } from "./cases/planned.ts";

const ROUTE =
  /^(?:Google's .+ API \(.+, scope .+\)|iii's browser worker on admin\.google\.com|the Directory API's v1\.1beta1 )/u;

for (const { contract, input } of plannedCases) {
  // oxlint-disable-next-line no-await-in-loop -- node:test runs top-level tests one after another
  await test(`${contract.id} takes its full input and refuses with its planned route`, async () => {
    const { run, sent } = withConnect(served, { body: {}, status: 200 });
    const result = await run(
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each case pairs a contract with its own input, which the table's type cannot say
      call(contract as never, { account: "work", ...input } as never)
    );
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered,
      contract.id
    );
    assert.equal(result.failure.why, "not_in_api");
    assert.match(result.failure.route, ROUTE);
    assert.equal(
      result.failure.message,
      `Google's API does not offer ${result.failure.capability}; planned route: ${result.failure.route}.`
    );
    assert.deepEqual(sent, []);
  });
}

await test("nineteen console capabilities are planned, each under its own name, each with a case", () => {
  const ids = plannedContracts.map((contract) => contract.id);
  assert.equal(new Set(ids).size, 19);
  assert.deepEqual(
    plannedCases.map((each) => each.contract.id).toSorted(),
    ids.toSorted()
  );
});

await test("a refusing function's input schema refuses what its route could not use", async () => {
  const { run, sent } = withConnect(served, { body: {}, status: 200 });
  const result = await run(
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the missing product_id is the point
    call(listLicenses, { account: "work" } as never)
  );
  assert.ok(
    result._tag === "Failure" &&
      result.failure._tag === "CallFailed" &&
      result.failure.code === "invalid_input"
  );
  assert.deepEqual(sent, []);
  // A user's licence is read per plan, a group's settings by address, and IMAP carries mail only.
  for (const [contract, input] of [
    [listLicenses, { product_id: "Google-Apps", user: "ada@example.com" }],
    [updateGroupSettings, { changes: {}, group: "g1" }],
    [
      startDataMigration,
      {
        data: ["mail", "calendar"],
        source: "imap",
        users: [{ from: "ada@example.org", to: "ada@example.com" }],
      },
    ],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one stand-in at a time keeps what each sent apart
    const refused = await run(
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each pairs a contract with an input it must refuse
      call(contract as never, input as never)
    );
    assert.ok(
      refused._tag === "Failure" &&
        Predicate.hasProperty(refused.failure, "code") &&
        refused.failure.code === "invalid_input",
      contract.id
    );
  }
  assert.deepEqual(sent, []);
});

await test("the README's table of planned functions says what the code does", () => {
  const readme = readFileSync(
    new URL("../README.md", import.meta.url),
    "utf-8"
  );
  for (const each of plannedRoutes) {
    assert.ok(
      readme.includes(
        `| \`${each.id}\` | ${each.readOnly ? "reads" : "writes"} | ${each.capability} | ${each.route} |`
      ),
      each.id
    );
  }
});
