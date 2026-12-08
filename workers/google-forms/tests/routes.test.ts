// What Google's Forms API does not offer: each such function refuses with NeedsAnotherRoute,
// naming the route planned for it, and asks Google nothing.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  BROWSER,
  deleteResponses,
  NeedsAnotherRoute,
  PLANNED,
  ROUTES,
  linkSheet,
  setValidation,
} from "../src/contracts.ts";
import { routesLive } from "../src/routes.ts";
import { forms } from "./harness.ts";

await test("every function waiting for a route has its capability and route named", () => {
  assert.equal(PLANNED.size, ROUTES.length);
  for (const contract of ROUTES) {
    const planned = PLANNED.get(contract.id);
    assert.ok(planned !== undefined, contract.id);
    assert.equal(planned.route, BROWSER, contract.id);
  }
});

await test("a capability Google's API lacks fails with NeedsAnotherRoute and sends nothing", async () => {
  const { run, sent } = forms();
  const deleted = await run(call(deleteResponses, { all: true, id: "f1" }));
  assert.ok(
    deleted._tag === "Failure" && deleted.failure instanceof NeedsAnotherRoute
  );
  assert.equal(deleted.failure.capability, "deleting responses");
  assert.equal(deleted.failure.route, BROWSER);
  assert.match(
    deleted.failure.message,
    /Not offered yet: deleting responses\. Planned route/u
  );
  assert.equal(sent.length, 0);
});

await test("every function waiting for a route is served", () => {
  assert.equal(routesLive.length, ROUTES.length);
});

await test("their inputs are checked before anything is refused", async () => {
  const { run, sent } = forms();
  const results = [
    await run(call(deleteResponses, { id: "f1" })),
    await run(
      call(deleteResponses, { all: true, id: "f1", response_ids: ["r1"] })
    ),
    await run(
      call(setValidation, {
        id: "f1",
        item_id: "a1",
        rule: { condition: "between", kind: "number", values: ["1"] },
      })
    ),
    await run(
      call(linkSheet, { id: "f1", new_title: "A", spreadsheet_id: "s1" })
    ),
  ];
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" &&
        !(result.failure instanceof NeedsAnotherRoute),
      JSON.stringify(result)
    );
  }
  const valid = await run(
    call(setValidation, {
      id: "f1",
      item_id: "a1",
      rule: { condition: "between", kind: "number", values: ["1", "10"] },
    })
  );
  assert.ok(
    valid._tag === "Failure" && valid.failure instanceof NeedsAnotherRoute
  );
  assert.equal(sent.length, 0);
});
