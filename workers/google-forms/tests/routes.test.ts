// What Google's Forms API does not offer: each such function refuses with NeedsAnotherRoute,
// naming the route planned for it, and asks Google nothing.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  BROWSER,
  deleteResponses,
  DRIVE,
  EMAIL,
  NeedsAnotherRoute,
  PLANNED,
  ROUTES,
  shareForm,
} from "../src/contracts.ts";
import { forms } from "./harness.ts";

await test("every function waiting for a route has its capability and route named", () => {
  assert.equal(PLANNED.size, ROUTES.length);
  for (const contract of ROUTES) {
    const planned = PLANNED.get(contract.id);
    assert.ok(planned !== undefined, contract.id);
    assert.ok([BROWSER, DRIVE, EMAIL].includes(planned.route), contract.id);
  }
});

await test("a capability Google's API lacks fails with NeedsAnotherRoute and sends nothing", async () => {
  const { run, sent } = forms();
  const deleted = await run(call(deleteResponses, { all: true, id: "f1" }));
  const shared = await run(
    call(shareForm, {
      email: "ada@example.com",
      id: "f1",
      role: "editor",
      type: "user",
    })
  );
  assert.ok(
    deleted._tag === "Failure" && deleted.failure instanceof NeedsAnotherRoute
  );
  assert.equal(deleted.failure.capability, "deleting responses");
  assert.equal(deleted.failure.route, BROWSER);
  assert.match(
    deleted.failure.message,
    /does not offer deleting responses; planned route/u
  );
  assert.ok(
    shared._tag === "Failure" && shared.failure instanceof NeedsAnotherRoute
  );
  assert.equal(shared.failure.route, DRIVE);
  assert.equal(sent.length, 0);
});
