// What the Admin SDK does not reach: each function refuses with NotOffered, naming the capability
// and its planned route, and sends nothing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { call } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import { NotOffered } from "../src/contracts.ts";
import { plannedContracts, plannedRoutes } from "../src/planned.ts";
import { served } from "../src/served.ts";

const ROUTE =
  /^(?:Google's .+ API \(.+, scope .+\)|iii's browser worker on admin\.google\.com|the Directory API's v1\.1beta1 )/u;

for (const contract of plannedContracts) {
  // oxlint-disable-next-line no-await-in-loop -- node:test runs top-level tests one after another
  await test(`${contract.id} refuses with its planned route`, async () => {
    const { run, sent } = withConnect(served, { body: {}, status: 200 });
    const result = await run(call(contract, { account: "work" }));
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

await test("eighteen console capabilities are planned, each under its own name", () => {
  const ids = plannedContracts.map((contract) => contract.id);
  assert.equal(new Set(ids).size, 18);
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
