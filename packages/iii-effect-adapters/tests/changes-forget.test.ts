// The records of one account, found by the owner its poll named and deleted whole: the cursor, the
// due list and the lock. Another account's records, and a cursor started afresh, stay.
import assert from "node:assert/strict";

import { Clock, Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, CallFailed, defineFunction, memoryState } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateSwap, stateTake } from "iii-effect/state";
import { test } from "vitest";

import { changes, PollFailed, refusedPoll } from "../src/changes.ts";
import { advanceUntil, testWorker } from "./support/test-worker.ts";

const Change = Schema.Struct({ event_id: Schema.String });
const onChanged = defineFunction({
  description: "Called once per change.",
  id: "stand-in::on-changed",
  input: Change,
  output: Change,
  private: true,
});
const KeysOf = Schema.Struct({ keys: Schema.Array(Schema.String) });

const ownerOf = (account: string) => ({
  account,
  account_id: `id-of-${account}`,
  connected_at: `when ${account} was connected`,
});

const world = () => {
  const state = memoryState();
  const owners = new Map([
    ["home", "home"],
    ["work", "work"],
  ]);
  const refusing = new Set<string>();
  /** How many more deletes state answers; after them it is away. */
  let deletes = Infinity;
  /** The cursors the polls were asked from, and what each finds. */
  const asked: (string | undefined)[] = [];
  const found: string[] = [];
  const raised: string[] = [];
  const { kept, layer, spec } = changes({
    event: onChanged,
    every: Effect.succeed("30 seconds"),
    keys: Effect.sync(() => [...owners.keys()]),
    poll: (cursor, key) => {
      asked.push(cursor);
      return refusing.has(key)
        ? Effect.fail(new PollFailed({ reason: `no account ${key}` }))
        : Effect.succeed({
            changes: found.map((event_id) => ({ event_id })),
            cursor: String(Number(cursor ?? 0) + 1),
            owner: ownerOf(owners.get(key) ?? key),
          });
    },
  });
  return {
    keysIn: (scope: string) =>
      Schema.decodeUnknownSync(KeysOf)(
        state("state::list_keys", { scope })?.value
      ).keys.toSorted(),
    kept,
    look: call(spec, {}),
    run: async <A, E>(program: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        program.pipe(
          Effect.provide(
            layer.pipe(
              Layer.provideMerge(
                testWorker({
                  intercept: (made, proceed) => {
                    if (made.functionId === onChanged.id) {
                      raised.push(
                        Schema.decodeUnknownSync(Change)(made.payload).event_id
                      );
                    }
                    if (made.functionId === stateTake.id) {
                      deletes -= 1;
                      if (deletes < 0) {
                        return Effect.fail(
                          new CallFailed({
                            code: "TIMEOUT",
                            functionId: made.functionId,
                            message: "state is away",
                          })
                        );
                      }
                    }
                    return proceed;
                  },
                  observed: (id) => id === onChanged.id,
                  state,
                })
              ),
              Layer.provideMerge(TestClock.layer())
            )
          )
        )
      ),
    asked,
    found,
    raised,
    refusing,
    setDeletes: (now: number) => {
      deletes = now;
    },
    watched: owners,
    state,
  };
};

const HOME = [`${onChanged.id}/home`, `${onChanged.id}/home#due`];

test("one account's cursor, due list and lock go, and the other account's stay", async () => {
  const at = world();
  await at.run(at.look);
  assert.deepEqual(await at.run(at.kept.owners), [
    ownerOf("home"),
    ownerOf("work"),
  ]);
  await at.run(at.kept.forget(ownerOf("work")));
  assert.deepEqual(at.keysIn("changes"), HOME);
  assert.equal(
    at.state("state::get", {
      key: `${onChanged.id}/work`,
      scope: "changes-looking",
    })?.value,
    null
  );
  assert.deepEqual(await at.run(at.kept.owners), [ownerOf("home")]);
});

test("the record of a key no longer looked at is found, and one started for another account stays", async () => {
  const at = world();
  await at.run(at.look);
  // The person points the key at another account, and takes the other key out of the settings.
  at.watched.set("home", "new");
  at.watched.delete("work");
  // One look drops the old account's records, the next starts the new one's.
  await at.run(at.look);
  await at.run(at.look);
  await at.run(at.kept.forget(ownerOf("home")));
  assert.deepEqual(
    at.keysIn("changes").filter((key) => key.includes("home")),
    HOME
  );
  await at.run(at.kept.forget(ownerOf("work")));
  assert.deepEqual(at.keysIn("changes"), HOME);
});

test("a key being looked at keeps its records until the look is over", async () => {
  const at = world();
  await at.run(at.look);
  const lock = { key: `${onChanged.id}/work`, scope: "changes-looking" };
  at.state("state::set", {
    ...lock,
    value: { holder: "a look", until: Date.now() + 60_000 },
  });
  await at.run(at.kept.forget(ownerOf("work")));
  const during = await at.run(at.kept.owners);
  assert.equal(during.length, 2);
  at.state("state::set", { ...lock, value: { holder: null, until: 0 } });
  await at.run(at.kept.forget(ownerOf("work")));
  assert.deepEqual(await at.run(at.kept.owners), [ownerOf("home")]);
});

test("a record from before owners were kept is nobody's until its next look", async () => {
  const at = world();
  at.state("state::set", {
    key: `${onChanged.id}/work`,
    scope: "changes",
    value: { cursor: "7", version: 1 },
  });
  at.state("state::set", {
    key: `${onChanged.id}/work#due`,
    scope: "changes",
    value: { cursor_version: 1, version: 1 },
  });
  assert.deepEqual(await at.run(at.kept.owners), []);
  await at.run(at.look);
  const looked = await at.run(at.kept.owners);
  assert.equal(looked.length, 2);
});

test("a key that goes on being looked at after its account went leaves no lock behind", async () => {
  const at = world();
  await at.run(at.look);
  at.refusing.add("work");
  await at.run(at.kept.forget(ownerOf("work")));
  await at.run(at.look);
  assert.deepEqual(at.keysIn("changes"), HOME);
  assert.deepEqual(at.keysIn("changes-looking"), [`${onChanged.id}/home`]);
});

test("a refused look at a key with records keeps its lock and records", async () => {
  const at = world();
  await at.run(at.look);
  at.refusing.add("work");
  await at.run(at.look);
  assert.equal(at.keysIn("changes").length, 4);
  assert.equal(at.keysIn("changes-looking").length, 2);
});

const ONLY_HOME = "a change";

test("another account signed in under the old one's name starts the key from now, and nothing of the old cursor is raised", async () => {
  const at = world();
  await at.run(at.look);
  at.watched.set("work", "new");
  // Both keys find it; only the account that is the same raises it.
  at.found.push(ONLY_HOME);
  const changed = await at.run(at.look);
  const work = changed.looks?.find(({ key }) => key === "work");
  assert.equal(work?.restarted, "account_changed");
  assert.equal(work.emitted, 0);
  assert.equal(work.more, true);
  assert.deepEqual(at.raised, [ONLY_HOME]);
  assert.deepEqual(at.keysIn("changes"), HOME, "the old records are gone");
  at.found.length = 0;
  at.asked.length = 0;
  await at.run(at.look);
  assert.deepEqual(at.asked, ["2", undefined], "work is asked from now");
  const owners = await at.run(at.kept.owners);
  assert.deepEqual(owners.map(({ account }) => account).toSorted(), [
    "home",
    "new",
  ]);
});

test("a look cut short between dropping the old account's two records does not stop the key", async () => {
  const at = world();
  await at.run(at.look);
  at.watched.set("work", "new");
  at.setDeletes(1);
  const cut = await at.run(at.look);
  const failed = cut.looks?.find(({ key }) => key === "work")?.failed;
  assert.match(failed ?? "", /state is away/u);
  at.setDeletes(Infinity);
  const next = await at.run(at.look);
  const work = next.looks?.find(({ key }) => key === "work");
  assert.deepEqual(work?.codes, ["starting_point"]);
  const owners = await at.run(at.kept.owners);
  assert.deepEqual(owners.map(({ account }) => account).toSorted(), [
    "home",
    "new",
  ]);
});

const HOUR_S = 3600;
const isDroppingLock = Schema.is(
  Schema.Struct({ scope: Schema.String, value: Schema.Null })
);

/** A worker of one key whose service refuses for an hour, and counts how often it is asked. */
const refusingForAnHour = (keys?: readonly string[]) => {
  let account = "work";
  let refusing = false;
  let asked = 0;
  const options = {
    event: onChanged,
    every: Effect.succeed("30 seconds" as const),
    poll: () =>
      Effect.suspend(() => {
        asked += 1;
        return refusing
          ? Effect.fail(
              refusedPoll({ message: "too many", retry_after: HOUR_S })
            )
          : Effect.succeed({
              changes: [],
              cursor: "1",
              owner: ownerOf(account),
            });
      }),
  };
  const watch =
    keys === undefined
      ? changes(options)
      : changes({ ...options, keys: Effect.succeed(keys) });
  return {
    ...watch,
    askedTimes: () => asked,
    refuse: Effect.sync(() => {
      refusing = true;
    }),
    /** The person removes the account and signs another in under its name. */
    signInAnother: Effect.sync(() => {
      account = "new";
      refusing = false;
    }),
  };
};

for (const keys of [undefined, ["work"]]) {
  test(`a refusal of a removed account holds up nobody signed in under its name, ${keys === undefined ? "with one record" : "with keys"}`, async () => {
    const at = refusingForAnHour(keys);
    const asks = (n: number) =>
      advanceUntil(`${n} asked`, () => at.askedTimes() >= n, "1 second");
    const waited = await Effect.runPromise(
      Effect.gen(function* takingTheName() {
        yield* asks(1);
        yield* at.refuse;
        yield* asks(2);
        yield* TestClock.adjust("5 minutes");
        assert.equal(at.askedTimes(), 2, "it waits as the service asked");
        yield* at.signInAnother;
        yield* at.kept.forget(ownerOf("work"));
        const from = yield* Clock.currentTimeMillis;
        yield* asks(3);
        return (yield* Clock.currentTimeMillis) - from;
      }).pipe(
        Effect.provide(
          at.layer.pipe(
            Layer.provideMerge(
              testWorker({
                observed: (id) => id === onChanged.id,
                state: memoryState(),
              })
            ),
            Layer.provideMerge(TestClock.layer())
          )
        )
      )
    );
    assert.ok(waited <= 2000, `asked after ${waited} ms`);
  });
}

test("the wait ends though state fails at the lock, since the records it is known by are gone", async () => {
  const at = refusingForAnHour(["work"]);
  const asks = (n: number) =>
    advanceUntil(`${n} asked`, () => at.askedTimes() >= n, "1 second");
  const waited = await Effect.runPromise(
    Effect.gen(function* failingAtTheLock() {
      yield* asks(1);
      yield* at.refuse;
      yield* asks(2);
      yield* at.signInAnother;
      const failure = yield* Effect.flip(at.kept.forget(ownerOf("work")));
      assert.equal(failure.code, "TIMEOUT");
      const from = yield* Clock.currentTimeMillis;
      yield* asks(3);
      return (yield* Clock.currentTimeMillis) - from;
    }).pipe(
      Effect.provide(
        at.layer.pipe(
          Layer.provideMerge(
            testWorker({
              // Only deleting a lock puts null in its place.
              intercept: ({ functionId, payload }, proceed) =>
                functionId === stateSwap.id && isDroppingLock(payload)
                  ? Effect.fail(
                      new CallFailed({
                        code: "TIMEOUT",
                        functionId,
                        message: "state is away",
                      })
                    )
                  : proceed,
              observed: (id) => id === onChanged.id,
              state: memoryState(),
            })
          ),
          Layer.provideMerge(TestClock.layer())
        )
      )
    )
  );
  assert.ok(waited <= 2000, `asked after ${waited} ms`);
});

test("a look that removes nothing leaves a refused account's wait as it is", async () => {
  const at = refusingForAnHour(["work"]);
  const asks = (n: number) =>
    advanceUntil(`${n} asked`, () => at.askedTimes() >= n, "1 second");
  await Effect.runPromise(
    Effect.gen(function* removingAnother() {
      yield* asks(1);
      yield* at.refuse;
      yield* asks(2);
      yield* at.kept.forget(ownerOf("home"));
      yield* TestClock.adjust("5 minutes");
      assert.equal(at.askedTimes(), 2);
    }).pipe(
      Effect.provide(
        at.layer.pipe(
          Layer.provideMerge(
            testWorker({
              observed: (id) => id === onChanged.id,
              state: memoryState(),
            })
          ),
          Layer.provideMerge(TestClock.layer())
        )
      )
    )
  );
});
