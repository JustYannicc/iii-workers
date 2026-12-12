// Following or unfollowing a creator acts as the person where the creator may see it, and nothing
// serves its route: it refuses with NotOffered at once, before anything is asked of approval-gate.
// Served behind the rules' guard, a call they hold never runs; one they let through refuses even
// with the person's exact allow, which stays unspent.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, Option, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  CallFailed,
  call,
  decide,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import { GateStandIn } from "person-approval/testing";

import manifest from "../package.json" with { type: "json" };
import {
  describeFollowing,
  NotOffered,
  setFollowing,
} from "../src/contracts.ts";
import { describeFollowingLive, sending } from "../src/functions.ts";
import { reasonFor, refusals, ROUTE } from "../src/refusals.ts";
import { settings } from "../src/settings.ts";

type Decision = typeof decide.output.Type;

const HOLD: Decision = {
  decision: "hold",
  evaluated: ["sends:hold"],
  reason: "it acts as the person where others see it",
  rule: "sends",
  sentence: "A person approves what others see.",
};

/** The rules letting the call through: a rule someone set to allow it every time. */
const CONTINUE: Decision = {
  decision: "continue",
  evaluated: ["always-allow:continue"],
  reason: "a person chose to always allow it",
  rule: "always-allow",
  sentence: "Always allow Nebula.",
};

const FOLLOW = {
  account: "personal",
  channel: "some-creator",
  following: true,
} as const;
const SESSION = "session-1";
const FROM_SESSION = { metadata: { __harness_session: SESSION } };

/** The function a wide event is of, where it is one function's. */
const ranFunction = Schema.decodeUnknownOption(
  Schema.Struct({ iii: Schema.Struct({ function: Schema.String }) })
);

/**
 * Following as the worker serves it, behind the guard with the rules answering `decision`, and the
 * person's exact allow held by the gate stand-in. What it failed with, what was asked of the gate,
 * how many allows it still holds, and the functions that ran.
 */
const attempt = async (decision: Decision) => {
  const events: WideEvent[] = [];
  const gate = new GateStandIn();
  gate.allow(setFollowing, FOLLOW, SESSION);
  const rules = serve(implement(decide, () => Effect.succeed(decision)));
  const worker = Layer.mergeAll(sending, rules, serve(gate.consume)).pipe(
    Layer.provide(settings.of({ include_podcasts: true })),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "harness" },
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const failure = await Effect.runPromise(
    Effect.flip(call(setFollowing, FOLLOW, FROM_SESSION)).pipe(
      Effect.provide(worker)
    )
  );
  const ran = events.map((event) =>
    Option.getOrUndefined(
      Option.map(ranFunction(event), ({ iii }) => iii.function)
    )
  );
  const event = events.find(
    (each) =>
      Option.getOrUndefined(
        Option.map(ranFunction(each), ({ iii }) => iii.function)
      ) === setFollowing.id
  );
  return { event, failure, gate, ran };
};

await test("following is marked as acting where others see it, and says why it refuses", () => {
  assert.equal(setFollowing.onBehalf, "sends");
  assert.ok((setFollowing.refuses ?? "").trim() !== "");
});

await test("a follow the rules hold never runs", async () => {
  const { failure, gate, ran } = await attempt(HOLD);
  assert.ok(failure instanceof CallFailed);
  assert.equal(failure.code, "held");
  assert.deepEqual(gate.asked, []);
  assert.deepEqual(ran, ["rules::decide", setFollowing.id]);
});

await test("a follow the rules let through refuses with NotOffered, and the person's allow stays unspent", async () => {
  const { failure, gate, ran } = await attempt(CONTINUE);
  assert.ok(failure instanceof NotOffered);
  assert.deepEqual(
    {
      capability: failure.capability,
      reason: failure.reason,
      route: failure.route,
    },
    {
      capability: refusals.follow.capability,
      reason: reasonFor(refusals.follow),
      route: ROUTE,
    }
  );
  assert.deepEqual(gate.asked, []);
  assert.equal(gate.size, 1);
  assert.deepEqual(ran, ["rules::decide", setFollowing.id]);
});

await test("a refused follow says on its wide event what it refused, for which account, with the podcasts setting", async () => {
  const { event, failure } = await attempt(CONTINUE);
  assert.ok(failure instanceof NotOffered);
  assert.deepEqual(event?.nebula, {
    account: FOLLOW.account,
    include_podcasts: true,
    refused: refusals.follow.capability,
  });
  assert.equal(event?.refused, setFollowing.refuses);
});

await test("the person approving reads what, which channel and which account", async () => {
  const worker = serve(describeFollowingLive).pipe(
    Layer.provideMerge(testLayer({ name: manifest.name }))
  );
  const summaries = await Effect.runPromise(
    Effect.all(
      [FOLLOW, { channel: "some-creator", following: false }].map((input) =>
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
