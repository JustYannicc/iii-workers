// What a watch leaves behind when the person removes the account it reads: nothing, and whoever
// still follows it is told that it is over.
import assert from "node:assert/strict";

import { Effect, Result } from "effect";
import { createLogger } from "evlog";
import { EvlogLogger } from "iii-effect";
import { test } from "vitest";

import { begin, kindsOf, run, setup, status, wait } from "./support/watch.ts";

const owner = {
  account: "work",
  account_id: "a1",
  connected_at: "2026-12-01T10:00:00Z",
};
const other = { ...owner, account_id: "a2" };

const forget = (at: ReturnType<typeof setup>, whose: typeof owner) =>
  at.kept
    .forget(whose)
    .pipe(Effect.provideService(EvlogLogger, createLogger()));
const isKept = Effect.map(Effect.result(status()), Result.isSuccess);

test("a removed account's watch tells its chat that it is over, then goes", async () => {
  const at = setup({ owner });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      assert.deepEqual(yield* at.kept.owners, [owner]);
      yield* forget(at, owner);
      assert.equal(yield* isKept, false);
      assert.deepEqual(yield* at.kept.owners, []);
      yield* wait(3);
    })
  );
  assert.deepEqual(
    at.service.told.map(({ final_event, stopped_because }) => [
      final_event,
      stopped_because,
    ]),
    [[true, "unreadable"]]
  );
});

test("its last event names what was found and not told", async () => {
  let refused = true;
  const at = setup({ owner, refuseRaise: () => refused });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      at.service.change({ column: "doing" });
      // One look, and the event not yet tried often enough to be passed over.
      yield* wait(1.25);
      assert.deepEqual(kindsOf((yield* status()).untold), ["moved"]);
      assert.equal(at.service.told.length, 0);
      refused = false;
      yield* forget(at, owner);
      assert.equal(yield* isKept, false);
    })
  );
  assert.deepEqual(
    at.service.told.map(({ items }) => kindsOf(items)),
    [["moved"]]
  );
});

test("one nobody follows any more goes without a word", async () => {
  const at = setup({ owner });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      at.service.observed = false;
      yield* forget(at, owner);
      assert.equal(yield* isKept, false);
    })
  );
  assert.equal(at.service.told.length, 0);
});

test("one whose last event the engine refused stays until it went out", async () => {
  let refused = true;
  const at = setup({ owner, refuseRaise: () => refused });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      yield* forget(at, owner);
      assert.equal(yield* isKept, true);
      assert.deepEqual(yield* at.kept.owners, [owner]);
      refused = false;
      yield* forget(at, owner);
      assert.equal(yield* isKept, false);
    })
  );
  assert.equal(at.service.told.length, 1);
});

test("a watch of another account, or of none that is known, stays", async () => {
  await Promise.all(
    [other, undefined].map(async (whose) => {
      const at = setup(whose === undefined ? {} : { owner: whose });
      await run(
        at,
        Effect.gen(function* body() {
          yield* begin();
          yield* forget(at, owner);
          assert.equal((yield* status()).status, "active");
        })
      );
      assert.equal(at.service.told.length, 0);
    })
  );
});
