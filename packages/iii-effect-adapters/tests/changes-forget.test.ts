// The records of one account, found by the owner its poll named and deleted whole: the cursor, the
// due list and the lock. Another account's records, and a cursor started afresh, stay.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, defineFunction, memoryState } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { changes, PollFailed } from "../src/changes.ts";
import { testWorker } from "./support/test-worker.ts";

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
  connected_at: "2026-12-01T00:00:00.000Z",
});

const world = () => {
  const state = memoryState();
  const owners = new Map([
    ["home", "home"],
    ["work", "work"],
  ]);
  const refusing = new Set<string>();
  const { kept, layer, spec } = changes({
    event: onChanged,
    every: Effect.succeed("30 seconds"),
    keys: Effect.sync(() => [...owners.keys()]),
    poll: (cursor, key) =>
      refusing.has(key)
        ? Effect.fail(new PollFailed({ reason: `no account ${key}` }))
        : Effect.succeed({
            changes: [],
            cursor: String(Number(cursor ?? 0) + 1),
            owner: ownerOf(owners.get(key) ?? key),
          }),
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
                testWorker({ observed: (id) => id === onChanged.id, state })
              ),
              Layer.provideMerge(TestClock.layer())
            )
          )
        )
      ),
    refusing,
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
