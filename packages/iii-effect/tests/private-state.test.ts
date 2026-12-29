// A worker's private state: claimed when it is first needed, refused in a renamed worker, and every
// write answered only once it is on disk.
import assert from "node:assert/strict";

import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { test } from "vitest";

import { memoryState, testLayer } from "../src/index.ts";
import {
  claimNamespace,
  privateAccessors,
  privateState,
  WORKER_RENAMED,
} from "../src/private-state.ts";
import { stateSwap } from "../src/state.ts";

const SCOPE = "notes.items";
const Note = Schema.Struct({ text: Schema.String });
const { get, list, swap } = privateAccessors("notes", Schema.Unknown);
const ids = [get.id, list.id, swap.id];
const answered = Schema.decodeUnknownSync(stateSwap.output);

/** The state worker: no accessors until the claim, and `claimed` and `swapped` change what it answers. */
const world = ({
  claimed = {},
  name = "",
  swapped = { durable: true },
}: {
  readonly claimed?: object;
  readonly name?: string;
  readonly swapped?: object;
} = {}) => {
  const state = memoryState();
  const calls: { readonly id: string; readonly payload: unknown }[] = [];
  let ready = false;
  const layer = testLayer({
    name: "notes",
    state: (id, payload) => {
      calls.push({ id, payload });
      if (id === claimNamespace.id) {
        ready = true;
        return {
          value: { claimed: true, functions: ids, scopes: [SCOPE], ...claimed },
        };
      }
      if (!ready || !ids.includes(id)) {
        return;
      }
      const answer = state(id.replace("notes::", ""), payload);
      return id === swap.id && answer !== undefined
        ? { value: { ...answered(answer.value), ...swapped } }
        : answer;
    },
  }).pipe(
    Layer.provideMerge(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({ env: { III_WORKER_NAME: name } })
      )
    )
  );
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof layer>>
  ) => await Effect.runPromise(effect.pipe(Effect.provide(layer)));
  return { calls, run };
};

const own = privateState("notes", [SCOPE]);
const notes = own.scope(SCOPE, Note);

test("the first call that finds no accessor claims the scopes once and is sent again", async () => {
  const { calls, run } = world();
  const read = await run(
    Effect.gen(function* twice() {
      yield* notes.get("a");
      return yield* notes.get("a");
    })
  );
  assert.equal(read, null);
  assert.deepEqual(
    calls.map(({ id }) => id),
    [get.id, claimNamespace.id, get.id, get.id]
  );
  assert.deepEqual(calls[1]?.payload, {
    functions_prefix: "notes",
    scopes: [SCOPE],
  });
});

test("a write asks for the disk, and goes through only over what was read", async () => {
  const { calls, run } = world();
  const first = { text: "one" };
  const answers = await run(
    Effect.gen(function* write() {
      yield* own.claim;
      return [
        yield* notes.swap("a", first),
        yield* notes.swap("a", { text: "two" }),
        yield* notes.swap("a", { text: "two" }, first),
        yield* notes.get("a"),
      ];
    })
  );
  assert.deepEqual(answers, [true, false, true, { text: "two" }]);
  // Nothing to expect is left out, not sent as null.
  assert.deepEqual(
    calls.filter(({ id }) => id === swap.id).map(({ payload }) => payload),
    [
      { value: first },
      { value: { text: "two" } },
      { expected: first, value: { text: "two" } },
    ].map((sent) => ({ durable: true, key: "a", scope: SCOPE, ...sent }))
  );
});

test("a write the state worker does not call saved fails", async () => {
  for (const swapped of [{}, { durable: false }]) {
    const { run } = world({ swapped });
    // oxlint-disable-next-line no-await-in-loop -- one world after the other.
    const failure = await run(
      notes.swap("a", { text: "one" }).pipe(Effect.flip)
    );
    assert.equal(failure.code, "invalid_output");
  }
});

test("a list leaves removed keys out, and no other value", async () => {
  const { run } = world();
  const counts = own.scope(SCOPE, Schema.Finite);
  const kept = await run(
    Effect.gen(function* remove() {
      yield* counts.swap("a", 1);
      yield* counts.swap("b", 0);
      yield* counts.swap("a", null, 1);
      return yield* counts.list;
    })
  );
  assert.deepEqual(kept, [0]);
});

test("a stored value of another shape is a failure, not a value", async () => {
  const { run } = world();
  const failure = await run(
    Effect.gen(function* read() {
      yield* own.scope(SCOPE, Schema.Finite).swap("a", 1);
      return yield* notes.get("a");
    }).pipe(Effect.flip)
  );
  assert.equal(failure.code, "invalid_output");
});

test("a value of another shape is not written", async () => {
  const { calls, run } = world();
  const whole = own.scope(SCOPE, Schema.Int);
  const failure = await run(whole.swap("a", 1.5).pipe(Effect.flip));
  assert.equal(failure.code, "invalid_input");
  assert.deepEqual(calls, []);
});

test("a first write claims, and is sent once more", async () => {
  const { calls, run } = world();
  assert.equal(await run(notes.swap("a", { text: "one" })), true);
  assert.deepEqual(
    calls.map(({ id }) => id),
    [swap.id, claimNamespace.id, swap.id]
  );
});

test("a claim that did not reserve every scope and accessor fails", async () => {
  for (const claimed of [{ scopes: [] }, { functions: ids.slice(1) }]) {
    const { run } = world({ claimed });
    // oxlint-disable-next-line no-await-in-loop -- one world after the other.
    const failure = await run(own.claim.pipe(Effect.flip));
    assert.equal(failure.code, "invalid_output");
  }
});

test("a worker under another name reaches nothing, and one named as it is does", async () => {
  const renamed = world({ name: "notes-2" });
  const codes = await renamed.run(
    Effect.gen(function* refusals() {
      return [
        yield* own.claim.pipe(Effect.flip),
        yield* notes.get("a").pipe(Effect.flip),
        yield* notes.list.pipe(Effect.flip),
        yield* notes.swap("a", null).pipe(Effect.flip),
      ].map(({ code }) => code);
    })
  );
  assert.deepEqual(
    codes,
    codes.map(() => WORKER_RENAMED)
  );
  assert.deepEqual(renamed.calls, []);
  await world({ name: "notes" }).run(notes.get("a"));
});
