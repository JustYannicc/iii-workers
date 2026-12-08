// What cannot be done from outside the person's phone: every such function refuses with why, and
// sends nothing anywhere.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import { IMPOSSIBLE, NotPossible, startNavigation } from "../src/contracts.ts";
import { impossibleLive } from "../src/impossible.ts";
import { maps } from "./harness.ts";

await test("navigation refuses with why, and points at the route and its link", async () => {
  const { run, sent } = maps({ body: {}, status: 200 });
  const result = await run(
    call(startNavigation, { destination: { address: "Musée du Louvre" } })
  );
  assert.deepEqual(sent, []);
  assert.ok(result._tag === "Failure" && result.failure instanceof NotPossible);
  assert.match(result.failure.reason, /google-maps::routes::compute/u);
});

await test("every not-possible function is served and says why", () => {
  assert.equal(impossibleLive.length, IMPOSSIBLE.size);
  assert.equal(IMPOSSIBLE.size, 6);
  for (const [id, { reason }] of IMPOSSIBLE) {
    assert.match(id, /^google-maps::/u);
    assert.ok(reason.length > 20, id);
  }
});
