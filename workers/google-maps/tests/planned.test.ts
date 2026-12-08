// What the Maps Platform API does not offer: every such function refuses with its route, and
// sends nothing anywhere.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  BROWSER,
  BYTES,
  EXPORT,
  listSaved,
  NeedsAnotherRoute,
  PLANNED,
  readTimeline,
  writeReview,
} from "../src/contracts.ts";
import { plannedLive } from "../src/planned.ts";
import { maps } from "./harness.ts";

await test("a planned function refuses with what is missing and its route, and sends nothing", async () => {
  const { run, sent } = maps({ body: {}, status: 200 });
  const result = await run(call(listSaved, {}));
  assert.deepEqual(sent, []);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NeedsAnotherRoute
  );
  assert.equal(result.failure.route, BROWSER);
  assert.match(result.failure.message, /saved places and lists/u);
});

await test("the timeline names the phone's export as its route", async () => {
  const { run } = maps({ body: {}, status: 200 });
  const result = await run(
    call(readTimeline, { from: "2026-11-01", to: "2026-11-30" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NeedsAnotherRoute
  );
  assert.equal(result.failure.route, EXPORT);
});

await test("a planned write still checks its input first", async () => {
  const { run } = maps({ body: {}, status: 200 });
  const result = await run(call(writeReview, { place_id: "ChIJk", rating: 9 }));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure instanceof NeedsAnotherRoute, false);
});

await test("every planned function is served and named with its route", () => {
  assert.equal(plannedLive.length, PLANNED.size);
  for (const [id, { route }] of PLANNED) {
    assert.match(id, /^google-maps::/u);
    assert.ok([BROWSER, BYTES, EXPORT].includes(route), id);
  }
});
