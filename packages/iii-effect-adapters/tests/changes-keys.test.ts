/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// changes() for a worker with several accounts and several events: a record per key, one key's
// failure holding no other, each change raised on the event its route names, the poll's own codes.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, defineFunction, memoryState } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateGet } from "iii-effect/state";

import { changes, PollFailed } from "../src/changes.ts";
import { testWorker } from "./support/test-worker.ts";

const Video = Schema.Struct({
  event_id: Schema.String,
  kind: Schema.Literals(["upload", "live"]),
});
type Video = typeof Video.Type;

const Cursor = Schema.Struct({ cursor: Schema.String });

const onUpload = defineFunction({
  description: "Called once per upload.",
  id: "stand-in::on-upload",
  input: Video,
  output: Video,
  private: true,
});
const onLive = defineFunction({
  description: "Called once per live stream.",
  id: "stand-in::on-live",
  input: Video,
  output: Video,
  private: true,
});

// Each account's videos, in order; a cursor is how many were read.
const accounts = () => {
  const videos = new Map<string, Video[]>([
    ["home", []],
    ["work", []],
  ]);
  const refusing = new Set<string>();
  const asked: string[] = [];
  return {
    add: (account: string, kind: Video["kind"]) => {
      const list = videos.get(account) ?? [];
      list.push({ event_id: `${account}/${kind}/${list.length}`, kind });
      videos.set(account, list);
    },
    asked,
    poll: (cursor: string | undefined, account: string) =>
      Effect.suspend(() => {
        asked.push(account);
        if (refusing.has(account)) {
          return Effect.fail(
            new PollFailed({ reason: `${account} is signed out` })
          );
        }
        const list = videos.get(account) ?? [];
        const from = cursor === undefined ? list.length : Number(cursor);
        return Effect.succeed({
          changes: list.slice(from),
          cursor: String(list.length),
          said: from > 0 && from === list.length ? [] : ["beyond_newest"],
        });
      }),
    refusing,
  };
};

const setup = (observed: ReadonlySet<string>) => {
  const service = accounts();
  const state = memoryState();
  const raised: { readonly event: string; readonly id: string }[] = [];
  const { layer, spec } = changes({
    also: [onLive],
    event: onUpload,
    every: Effect.succeed("30 seconds"),
    keys: Effect.succeed(["work", "home"]),
    poll: service.poll,
    route: (video) => (video.kind === "live" ? onLive : onUpload),
  });
  const worker = testWorker({
    intercept: (made, proceed) =>
      made.functionId === onUpload.id || made.functionId === onLive.id
        ? Effect.tap(proceed, () =>
            Effect.sync(() => {
              raised.push({
                event: made.functionId,
                id: Schema.decodeUnknownSync(Video)(made.payload).event_id,
              });
            })
          )
        : proceed,
    observed: (id) => observed.has(id),
    state,
  });
  const run = async <A, E>(program: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(
      program.pipe(
        Effect.provide(
          layer.pipe(
            Layer.provideMerge(worker),
            Layer.provideMerge(TestClock.layer())
          )
        )
      )
    );
  return { raised, run, service, spec };
};

await test("each key keeps its own record, and one key failing holds no other", async () => {
  const { raised, run, service, spec } = setup(new Set([onUpload.id]));
  const result = await run(
    Effect.gen(function* keyed() {
      yield* call(spec, {});
      service.add("work", "upload");
      service.add("home", "upload");
      service.refusing.add("home");
      const second = yield* call(spec, {});
      const records = {
        home: yield* call(stateGet, {
          key: `${onUpload.id}/home`,
          scope: "changes",
        }),
        work: yield* call(stateGet, {
          key: `${onUpload.id}/work`,
          scope: "changes",
        }),
      };
      service.refusing.delete("home");
      const third = yield* call(spec, {});
      return { records, second, third };
    })
  );
  assert.deepEqual(
    result.second.looks?.map(({ emitted, failed, key }) => ({
      emitted,
      failed,
      key,
    })),
    [
      { emitted: 1, failed: undefined, key: "work" },
      { emitted: 0, failed: "home is signed out", key: "home" },
    ]
  );
  // Home's record stayed where it was; work's moved on.
  assert.deepEqual(
    {
      home: Schema.decodeUnknownSync(Cursor)(result.records.home).cursor,
      work: Schema.decodeUnknownSync(Cursor)(result.records.work).cursor,
    },
    { home: "0", work: "1" }
  );
  assert.equal(result.third.emitted, 1);
  assert.deepEqual(
    raised.map(({ id }) => id),
    ["work/upload/0", "home/upload/0"]
  );
  assert.deepEqual(service.asked, [
    "work",
    "home",
    "work",
    "home",
    "work",
    "home",
  ]);
});

await test("a poll fails only when every key failed, so the clock backs off", async () => {
  const { run, service, spec } = setup(new Set([onUpload.id]));
  service.refusing.add("work");
  service.refusing.add("home");
  const failure = await run(Effect.flip(call(spec, {})));
  assert.ok(failure instanceof PollFailed);
  assert.equal(failure.reason, "work is signed out; home is signed out");
});

await test("each change goes out on the event its route names, polled while any of them is observed", async () => {
  // Only the live event is observed: the look still runs, and raises on both.
  const { raised, run, service, spec } = setup(new Set([onLive.id]));
  const looked = await run(
    Effect.gen(function* routed() {
      yield* call(spec, {});
      service.add("work", "upload");
      service.add("work", "live");
      return yield* call(spec, {});
    })
  );
  assert.equal(looked.emitted, 2);
  assert.deepEqual(raised, [
    { event: onUpload.id, id: "work/upload/0" },
    { event: onLive.id, id: "work/live/1" },
  ]);
});

await test("the poll's own codes are said beside the helper's", async () => {
  const { run, service, spec } = setup(new Set([onUpload.id]));
  const looked = await run(
    Effect.gen(function* said() {
      yield* call(spec, {});
      service.add("work", "upload");
      return yield* call(spec, {});
    })
  );
  const work = looked.looks?.find(({ key }) => key === "work");
  assert.deepEqual(work?.said, ["beyond_newest"]);
  assert.deepEqual(work?.codes, undefined);
});
