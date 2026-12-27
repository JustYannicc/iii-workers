// A change that carries what was given for one person, and whose answer is lost on the way: it says that
// it may have been made, and that person is asked anew before another try. One that never left says that
// nothing was sent. Through the kit a service's worker sends with, and connect's own request code.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { test } from "vitest";

import { InputNotGiven } from "../src/contracts.ts";
import { defineService, inputFor, ServiceUnavailable } from "../src/kit.ts";
import {
  ask,
  FOR_BO,
  give,
  KEPT,
  LOST,
  main,
  posted,
  provider,
  tasks,
  world,
} from "./inputs-ahead-world.ts";
import { UNSURE } from "./redirecting.ts";

const NEW_BO = "bo@example.com";
const change = {
  account: main.account,
  body: {
    password: inputFor("password", NEW_BO),
    primaryEmail: NEW_BO,
  },
  method: "POST",
  path: LOST,
} as const;

test("a change that carried a given password and got no answer may have been made, and the next was surely not sent", async () => {
  const { made, run } = world();
  const kit = defineService(tasks);
  const before = provider.apiCalls.length;
  const { early, late, lost } = await run(
    Effect.gen(function* giveAndSend() {
      const notYet = yield* Effect.flip(kit.sendGiven(change));
      yield* ask({ id: NEW_BO, name: "Bo Lee (bo@example.com)" });
      yield* give(FOR_BO, NEW_BO);
      const cutOff = yield* Effect.flip(kit.sendGiven(change));
      const again = yield* Effect.flip(kit.sendGiven(change));
      return { early: notYet, late: again, lost: cutOff };
    })
  );
  assert.ok(lost instanceof ServiceUnavailable, String(lost));
  assert.match(lost.message, UNSURE);
  for (const unsent of [early, late]) {
    assert.ok(unsent instanceof InputNotGiven, String(unsent));
    assert.match(unsent.message, /^Nothing was sent: .*ask for it first/u);
    assert.doesNotMatch(unsent.message, UNSURE);
  }
  // It went out once, and what was given is gone with it.
  assert.deepEqual(posted(before), [`POST ${LOST}`]);
  assert.ok(!made.secrets.has(KEPT));
});
