// What the worker tells connect's page: which tool answers as which account, by its own check.
import assert from "node:assert/strict";

import { ServiceUnavailable } from "connect/service-contract";
import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { checkTools, listTools, toolsInUse } from "../src/contracts.ts";
import { world } from "./harness.ts";

const checked = Effect.gen(function* checked() {
  yield* call(checkTools, {});
  const { tools } = yield* call(toolsInUse, {});
  const listed = yield* call(listTools, {});
  return { listed, tools };
});
const accounts = { gitlab: ["work", "home"] };

test("connect hears which tool works with which account", async () => {
  const result = await world({ accounts, caller: "connect" }).run(checked);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.tools, [
    { account: "work", name: "glab", service: "gitlab", works: true },
    { account: "home", name: "glab", service: "gitlab", works: true },
  ]);
  assert.equal(result.success.listed.tools[0]?.accounts.length, 2);
});

test("a tool the service refuses does not work with the account", async () => {
  const result = await world({
    accounts,
    answer: () => ({ body: "{}", status: 401 }),
    caller: "connect",
  }).run(checked);
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.tools.map(({ works }) => works),
    [false, false]
  );
});

test("a service that does not answer says nothing about the tool", async () => {
  const result = await world({
    accounts,
    caller: "connect",
    fails: new ServiceUnavailable({ reason: "away", service: "gitlab" }),
  }).run(checked);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.tools, []);
});

test("nobody but connect hears which tools use an account", async () => {
  const result = await world().run(call(toolsInUse, {}));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "NotConnect");
});
