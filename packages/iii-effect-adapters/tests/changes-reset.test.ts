// A reset racing a look: the reset takes a key's two records, one after the other, without the
// key's lock, so a look of another copy may come between its two takes, or between a look's own
// two reads. Copies share the engine's state; a copy pauses where the test says.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Deferred, Effect, Layer, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, defineFunction, memoryState } from "iii-effect";

import { changes } from "../src/changes.ts";
import { testWorker } from "./support/test-worker.ts";

const Change = Schema.Struct({ event_id: Schema.String, id: Schema.String });

const onChanged = defineFunction({
  description: "Called once per change.",
  id: "stand-in::on-changed",
  input: Change,
  output: Change,
  private: true,
});

const run = async <A, E>(program: Effect.Effect<A, E>) =>
  await Effect.runPromise(program);

const keyOf = Schema.decodeUnknownOption(Schema.Struct({ key: Schema.String }));

/** Where a copy pauses: right after the first call of `functionId` on `key`. */
interface Pause {
  readonly functionId: string;
  readonly key: string;
  readonly paused: Deferred.Deferred<boolean>;
  readonly resume: Deferred.Deferred<boolean>;
}

// Shared by every copy: the service's change log, the engine's state, and what was raised.
const world = () => {
  const log: string[] = [];
  const raised: string[] = [];
  const state = memoryState();
  const copy = () => {
    let polls = 0;
    let pause: Pause | undefined;
    const { layer, reset, spec } = changes({
      event: onChanged,
      every: Effect.succeed("30 seconds"),
      poll: (cursor) =>
        Effect.sync(() => {
          polls += 1;
          const from = cursor === undefined ? log.length : Number(cursor);
          return {
            changes: log
              .slice(from)
              .map((id, at) => ({ event_id: `${id}@${from + at}`, id })),
            cursor: String(log.length),
          };
        }),
    });
    const worker = testWorker({
      intercept: (made, proceed) => {
        const at = Option.getOrUndefined(keyOf(made.payload))?.key;
        const holding = pause;
        if (
          holding !== undefined &&
          made.functionId === holding.functionId &&
          at === holding.key
        ) {
          pause = undefined;
          return Effect.tap(proceed, () =>
            Deferred.succeed(holding.paused, true).pipe(
              Effect.andThen(Deferred.await(holding.resume))
            )
          );
        }
        if (made.functionId === onChanged.id) {
          return Effect.tap(proceed, () =>
            Effect.sync(() => {
              raised.push(Schema.decodeUnknownSync(Change)(made.payload).id);
            })
          );
        }
        return proceed;
      },
      observed: (id) => id === onChanged.id,
      state,
    });
    const within = <A, E>(
      program: Effect.Effect<A, E, Layer.Success<typeof worker>>
    ) =>
      program.pipe(
        Effect.provide(
          layer.pipe(
            Layer.provideMerge(worker),
            Layer.provideMerge(TestClock.layer())
          )
        )
      );
    return {
      look: async () => await run(within(call(spec, {}))),
      /** Pauses this copy after its next call of `functionId` on `key`, until resumed. */
      pauseAfter: async (functionId: string, key: string) => {
        const paused = await Effect.runPromise(Deferred.make<boolean>());
        const resume = await Effect.runPromise(Deferred.make<boolean>());
        pause = { functionId, key, paused, resume };
        return {
          paused: async () => await Effect.runPromise(Deferred.await(paused)),
          resume: async () =>
            await Effect.runPromise(Deferred.succeed(resume, true)),
        };
      },
      get polls() {
        return polls;
      },
      reset: async () => await run(within(call(reset, {}))),
    };
  };
  return {
    add: (id: string) => {
      log.push(id);
    },
    copy,
    /** The key's lock as a lease that has run out. */
    expireLock: () =>
      state("state::set", {
        key: onChanged.id,
        scope: "changes-looking",
        value: { holder: "gone", until: 0 },
      }),
    raised,
  };
};

const due = `${onChanged.id}#due`;

await test("a look between a reset's two takes writes nothing, and the key starts again from now after the reset", async () => {
  const at = world();
  const a = at.copy();
  const b = at.copy();
  await a.look();
  at.add("a");
  await a.look();

  // The reset takes the due list and pauses; B looks between the two takes.
  const held = await a.pauseAfter("state::delete", due);
  const resetting = a.reset();
  await held.paused();
  const between = await b.look();
  await held.resume();
  const { cleared } = await resetting;

  const fresh = await a.look();
  at.add("c");
  const after = await a.look();

  // B found a cursor without its due list: it stopped, writing nothing for the reset to miss.
  assert.deepEqual(between.codes, ["record_unreadable"]);
  assert.deepEqual(cleared, [due, onChanged.id]);
  assert.deepEqual(fresh.codes, ["starting_point"]);
  assert.deepEqual(after, { emitted: 1, more: false });
  assert.deepEqual(at.raised, ["a", "c"]);
});

await test("a look that read the due list before a reset and the cursor after another look started again stops, asking the service nothing", async () => {
  const at = world();
  const a = at.copy();
  const b = at.copy();
  await a.look();
  at.add("a");
  await a.look();

  // B reads the due list and pauses. The key is reset, and A starts it again from now.
  const held = await b.pauseAfter("state::get", due);
  const late = b.look();
  await held.paused();
  await a.reset();
  // B holds the key's lock while it pauses: its lease runs out, and A looks.
  at.expireLock();
  const restarted = await a.look();
  const polled = b.polls;
  await held.resume();
  const last = await late;

  assert.deepEqual(restarted.codes, ["starting_point"]);
  // B's due list was planned from a cursor newer than the one it now reads: it stops.
  assert.deepEqual(last, { codes: ["another_copy"], emitted: 0, more: false });
  assert.equal(b.polls, polled);
  assert.deepEqual(at.raised, ["a"]);
});
