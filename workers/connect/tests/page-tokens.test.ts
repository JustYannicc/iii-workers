// The one-time tokens of a page of connect's own (src/page-tokens.ts): each is good for a sign-in's
// time and no longer, and no more than fifty are ever kept, the oldest making room.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { TestClock } from "effect/testing";
import { onTestFinished, test } from "vitest";

import { pageTokens } from "../src/page-tokens.ts";
import { makeWorld, open } from "./harness.ts";

const LOGIN = "op@example.com";

const world = () => {
  const { close, run } = open(makeWorld({ sign_in_minutes: 10 }));
  onTestFinished(close);
  return run;
};

test("a token is good for a sign-in's time and no longer", async () => {
  const run = world();
  const exit = await run(
    Effect.gen(function* expiry() {
      const tokens = pageTokens();
      const token = yield* tokens.give(LOGIN);
      yield* TestClock.adjust("10 minutes");
      const last = yield* tokens.holds(token, LOGIN);
      yield* TestClock.adjust(1);
      return {
        held: yield* tokens.holds(token, LOGIN),
        last,
        taken: yield* tokens.take(token, LOGIN),
      };
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, { held: false, last: true, taken: false });
});

test("at most fifty tokens are kept: the oldest makes room, and the others stay", async () => {
  const run = world();
  const exit = await run(
    Effect.gen(function* cap() {
      const tokens = pageTokens();
      const given = yield* Effect.all(
        Array.from({ length: 50 }, () => tokens.give(LOGIN))
      );
      const all = yield* Effect.all(
        given.map((token) => tokens.holds(token, LOGIN))
      );
      const more = yield* tokens.give(LOGIN);
      const after = yield* Effect.all(
        [...given, more].map((token) => tokens.holds(token, LOGIN))
      );
      return { after, all };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(exit.value.all.every(Boolean));
  assert.deepEqual(
    exit.value.after,
    Array.from({ length: 51 }, (_, index) => index > 0)
  );
});
