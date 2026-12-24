// What this worker asks connect, and how seldom: connect answers a few times an hour, no more.
import assert from "node:assert/strict";

import { Effect, Layer, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { Registrations, registrationsAt } from "../src/registration.ts";
import { startConnect } from "./machine-stand-in.ts";

const ONE = "Ada/jobs";
const OTHER = "Ada/other";

/** What `how` answers: the token, or connect's reason for none. */
const said = (how: "ask" | "askAnew", repository = ONE) =>
  Effect.gen(function* answered() {
    const registrations = yield* Registrations;
    return yield* registrations[how](repository).pipe(
      Effect.map(Redacted.value),
      Effect.catch(({ reason }) => Effect.succeed(reason))
    );
  });

/** Connect's stand-in, asked on a clock that only the test moves. */
const world = async () => {
  const connect = await startConnect();
  const run = async <A>(effect: Effect.Effect<A, never, Registrations>) =>
    await Effect.runPromise(
      effect.pipe(
        Effect.provide(
          Layer.mergeAll(registrationsAt(connect.socket), TestClock.layer())
        )
      )
    );
  return { connect, run };
};

test("asked too often, connect is left alone until it said, for that repository only", async () => {
  const { connect, run } = await world();
  connect.refusals.push({ error: "too-many", retry_after_s: 90, status: 429 });
  await run(
    Effect.gen(function* asking() {
      assert.equal(yield* said("ask"), "too-many");
      yield* TestClock.adjust("89 seconds");
      assert.equal(yield* said("ask"), "too-many");
      assert.equal(yield* said("askAnew"), "too-many");
      assert.equal(connect.asked.length, 1);
      assert.equal(yield* said("ask", OTHER), connect.token);
      yield* TestClock.adjust("1 second");
      assert.equal(yield* said("ask"), connect.token);
      assert.equal(connect.asked.length, 3);
    })
  );
});

test("without a time, it is left alone for ten minutes", async () => {
  const { connect, run } = await world();
  connect.refusals.push({ error: "too-many", status: 429 });
  await run(
    Effect.gen(function* asking() {
      yield* said("ask");
      yield* TestClock.adjust("9 minutes");
      yield* said("ask");
      assert.equal(connect.asked.length, 1);
      yield* TestClock.adjust("1 minute");
      assert.equal(yield* said("ask"), connect.token);
    })
  );
});

test("whatever time connect names, it is asked again within the hour", async () => {
  for (const retry_after_s of [1e9, 1e308, -5]) {
    // eslint-disable-next-line no-await-in-loop -- one after the other
    const { connect, run } = await world();
    connect.refusals.push({ error: "too-many", retry_after_s, status: 429 });
    // eslint-disable-next-line no-await-in-loop -- one after the other
    await run(
      Effect.gen(function* asking() {
        assert.equal(yield* said("ask"), "too-many");
        yield* TestClock.adjust("1 hour");
        assert.equal(yield* said("ask"), connect.token);
      })
    );
  }
});

test("asked anew, connect's word counts; only one that says something of the old registration ends it", async () => {
  for (const [error, status, asks] of [
    ["github", 502, 2],
    ["nothing it knows", 500, 2],
    ["too-many", 429, 2],
    ["not-private", 403, 3],
    ["repository-changed", 409, 3],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- one after the other
    const { connect, run } = await world();
    // eslint-disable-next-line no-await-in-loop -- one after the other
    await run(
      Effect.gen(function* asking() {
        yield* said("ask");
        connect.refusals.push({ error, status });
        assert.equal(
          yield* said("askAnew"),
          status === 500 ? "no-answer" : error
        );
        assert.equal(yield* said("ask"), connect.token);
        assert.equal(connect.asked.length, asks, error);
      })
    );
  }
});
