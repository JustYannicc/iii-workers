// Following or unfollowing a creator acts as the person where the creator may see it: it is marked
// as a send, says why it refuses, and tells the person approving what, which channel and which
// account. How it refuses whatever the rules and the gate decided is in tests/approval.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { describeFollowing, setFollowing } from "../src/contracts.ts";
import { describeFollowingLive } from "../src/functions.ts";

await test("following is marked as acting where others see it, and says why it refuses", () => {
  assert.equal(setFollowing.onBehalf, "sends");
  assert.ok((setFollowing.refuses ?? "").trim() !== "");
});

await test("the person approving reads what, which channel and which account", async () => {
  const worker = serve(describeFollowingLive).pipe(
    Layer.provideMerge(testLayer({ name: manifest.name }))
  );
  const summaries = await Effect.runPromise(
    Effect.all(
      [
        { account: "personal", channel: "some-creator", following: true },
        { channel: "some-creator", following: false },
      ].map((input) =>
        call(describeFollowing, { arguments: input }).pipe(
          Effect.map(({ summary }) => summary)
        )
      )
    ).pipe(Effect.provide(worker))
  );
  assert.deepEqual(summaries, [
    "Follow the Nebula channel some-creator as account personal",
    "Stop following the Nebula channel some-creator as the default account",
  ]);
});
