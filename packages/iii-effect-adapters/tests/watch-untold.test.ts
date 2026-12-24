// What an event lists, what is named as untold, and what `watch` does with a watch it knows.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call, memoryState } from "iii-effect";
import { stateTake } from "iii-effect/state";
import { test } from "vitest";

import {
  begin,
  card,
  kindsOf,
  kindsTold,
  run,
  setup,
  status,
  wait,
} from "./support/watch.ts";

const SHORT = { unobservedMs: 5 * 60_000 };
const unwatch = () => call(card.unwatch, { watch_id: "w1" });

/** A watch whose observer leaves while a look finds that the card moved. */
const leavesDuringLook = (limits = SHORT) => {
  let leaves = false;
  const at: ReturnType<typeof setup> = setup({
    duringLook: () =>
      Effect.sync(() => {
        if (leaves) {
          leaves = false;
          at.service.observed = false;
        }
      }),
    limits,
  });
  const moves = Effect.gen(function* moveUnheard() {
    yield* begin();
    leaves = true;
    at.service.change({ column: "doing" });
    yield* wait(2);
    assert.equal(at.service.told.length, 0);
  });
  return { at, moves };
};

test("several changes are one event with an item each, under ids of their own", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      at.service.change({ column: "doing", comments: 1 });
      yield* wait(2);
      const [event] = at.service.told;
      assert.ok(event !== undefined);
      assert.deepEqual(event.items, [
        { event_id: "w1/1/2", kind: "moved" },
        { event_id: "w1/2/2", kind: "commented" },
      ]);
      assert.equal(event.event_id, "w1/3/2");
      for (const field of ["kind", "kinds"]) {
        assert.equal(field in event, false, "only an item has a kind");
      }
    })
  );
});

test("an item keeps its id in watch-status, in an event that grew, and oldest first", async () => {
  const { at, moves } = leavesDuringLook();
  await run(
    at,
    Effect.gen(function* body() {
      yield* moves;
      const { untold } = yield* status();
      assert.deepEqual(kindsOf(untold), ["moved"]);
      assert.deepEqual((yield* status()).untold, untold, "looking takes none");
      at.service.change({ comments: 1 });
      at.service.observed = true;
      yield* wait(1);
      assert.deepEqual(kindsTold(at), [["moved", "commented"]]);
      assert.deepEqual(at.service.told[0]?.items[0], untold[0]);
      assert.deepEqual((yield* status()).untold, []);
    })
  );
});

test("the same kind again before it was told is another change, and one taken back is none", async () => {
  for (const [column, isTold] of [
    ["review", true],
    ["todo", false],
  ] as const) {
    const { at, moves } = leavesDuringLook();
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    await run(
      at,
      Effect.gen(function* body() {
        yield* moves;
        const [first] = (yield* status()).untold;
        at.service.change({ column });
        at.service.observed = true;
        yield* wait(2);
        const told = at.service.told.flatMap(({ items }) => items);
        assert.equal(told.length, isTold ? 1 : 0);
        assert.notEqual(told[0]?.event_id, first?.event_id);
      })
    );
  }
});

test("an event that is sent again keeps its ids over a restart", async () => {
  const state = memoryState();
  let isRefusing = true;
  const first = setup({ refuseRaise: () => isRefusing, state });
  const before = await run(
    first,
    Effect.gen(function* body() {
      yield* begin();
      first.service.change({ column: "doing" });
      yield* wait(1.25);
      return (yield* status()).untold;
    })
  );
  assert.deepEqual(before, [{ event_id: "w1/1/2", kind: "moved" }]);
  isRefusing = false;
  const second = setup({ state });
  second.service.change({ column: "doing" });
  await run(second, wait(2));
  assert.deepEqual(
    second.service.told.map(({ event_id, items }) => [event_id, items]),
    [["w1/2/2", before]]
  );
});

test("what a look found and nobody came back for is named after the end, and once more by watch", async () => {
  const { at, moves } = leavesDuringLook();
  await run(
    at,
    Effect.gen(function* body() {
      yield* moves;
      const { untold } = yield* status();
      yield* wait(8);
      const over = yield* status();
      assert.equal(over.stopped_because, "no_observer");
      assert.deepEqual(over.untold, untold);
      // What happened while nobody looked comes after it, under ids of its own.
      at.service.change({ comments: 1 });
      at.service.observed = true;
      const again = yield* begin("w1", 30);
      assert.equal(again.status, "active");
      assert.equal(again.stopped_because, undefined);
      assert.equal(again.expires_at, new Date(30 * 60_000).toISOString());
      assert.deepEqual(kindsOf(again.untold), ["moved", "commented"]);
      assert.deepEqual(again.untold[0], untold[0]);
      assert.deepEqual((yield* status()).untold, []);
      yield* wait(3);
      assert.equal(at.service.told.length, 0, "the answer told it");
      at.service.change({ column: "review" });
      yield* wait(2);
      const ids = at.service.told.flatMap(({ event_id, items }) => [
        event_id,
        ...items.map((item) => item.event_id),
      ]);
      assert.equal(ids.length, 2);
      assert.ok(again.untold.every(({ event_id }) => !ids.includes(event_id)));
    })
  );
});

test("an event nobody came back for is named with its ids", async () => {
  let isRefusing = false;
  const at = setup({ limits: SHORT, refuseRaise: () => isRefusing });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      isRefusing = true;
      at.service.change({ column: "doing" });
      yield* wait(1.5);
      const { untold } = yield* status();
      assert.deepEqual(kindsOf(untold), ["moved"]);
      at.service.observed = false;
      yield* wait(8);
      const over = yield* status();
      assert.equal(over.stopped_because, "no_observer");
      assert.deepEqual(over.untold, untold);
      isRefusing = false;
      at.service.observed = true;
      assert.deepEqual((yield* begin()).untold, untold);
      assert.deepEqual((yield* status()).untold, []);
    })
  );
});

test("an expired watch starts again with the new expires_at", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin("w1", 3);
      yield* wait(4);
      assert.equal((yield* status()).status, "expired");
      const again = yield* begin("w1", 60);
      assert.equal(again.status, "active");
      assert.deepEqual(again.untold, []);
      at.service.change({ column: "doing" });
      yield* wait(2);
      assert.deepEqual(kindsTold(at), [[], ["moved"]]);
      const ids = at.service.told.map(({ event_id }) => event_id);
      assert.equal(new Set(ids).size, 2);
    })
  );
});

test("a thing that is done starts nothing: watch names what was not told, and no event follows", async () => {
  const { at, moves } = leavesDuringLook();
  await run(
    at,
    Effect.gen(function* body() {
      yield* moves;
      yield* wait(8);
      at.service.change({ state: "closed" });
      at.service.observed = true;
      const answer = yield* begin();
      assert.deepEqual(
        [answer.status, answer.stopped_because, kindsOf(answer.untold)],
        ["completed", "done", ["moved", "closed"]]
      );
      const again = yield* begin();
      assert.deepEqual([again.status, again.untold], ["completed", []]);
      const { looks } = at.service;
      yield* wait(5);
      assert.equal(at.service.looks, looks);
      assert.equal(at.service.told.length, 0);
    })
  );
});

test("a thing only its last look still knows is done, not unreadable", async () => {
  // As a service that answers 404 for what is closed: without a look before, that is a failure.
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      at.service.change({ state: "closed" });
      yield* wait(2);
      assert.equal((yield* status()).status, "completed");
      const from = at.service.before.length;
      assert.equal((yield* begin()).status, "completed");
      assert.equal(at.service.before[from], "todo", "the ended watch's look");
    })
  );
});

test("after unwatch nothing is untold, whatever was on its way or ended the watch", async () => {
  for (const endsFirst of [false, true]) {
    const { at, moves } = leavesDuringLook();
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    await run(
      at,
      Effect.gen(function* body() {
        yield* moves;
        yield* wait(endsFirst ? 8 : 0);
        assert.deepEqual(kindsOf((yield* status()).untold), ["moved"]);
        const stopped = yield* unwatch();
        assert.equal(
          stopped.stopped_because,
          endsFirst ? "no_observer" : "unwatched"
        );
        assert.deepEqual(stopped.untold, []);
        assert.deepEqual((yield* status()).untold, []);
        at.service.observed = true;
        assert.deepEqual((yield* begin()).untold, []);
      })
    );
  }
});

test("an ended watch's id is refused for another thing, and what it owes still arrives", async () => {
  let isRefusing = true;
  const at = setup({ refuseRaise: () => isRefusing });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      at.service.change({ column: "doing", state: "closed" });
      yield* wait(1.25);
      const { status: ended, untold } = yield* status();
      assert.equal(ended, "completed");
      assert.deepEqual(kindsOf(untold), ["moved", "closed"]);
      const refused = yield* Effect.flip(begin("w1", 600, "c2"));
      assert.equal(refused._tag, "WatchRefused");
      isRefusing = false;
      yield* wait(3);
      assert.deepEqual(
        at.service.told.map(({ items }) => items),
        [untold]
      );
      // Its record is kept after that, and the id still belongs to the first thing.
      const later = yield* Effect.flip(begin("w1", 600, "c2"));
      assert.equal(later._tag, "WatchRefused");
      yield* call(stateTake, { key: "w1", scope: "watches/stand-in::card" });
      at.service.change({ state: "open" });
      assert.equal((yield* begin("w1", 600, "c2")).status, "active");
    })
  );
});

test("an item watch-status named is told when the thing is done, though news names only the end", async () => {
  let leaves = false;
  const at: ReturnType<typeof setup> = setup({
    duringLook: () =>
      Effect.sync(() => {
        if (leaves) {
          leaves = false;
          at.service.observed = false;
        }
      }),
    limits: SHORT,
    // As GitLab's, Jira's and Todoist's: of a closed card there is nothing to say but that.
    news: ({ state }) => (state === "closed" ? [] : ["moved"]),
  });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      leaves = true;
      at.service.change({ column: "doing" });
      yield* wait(2);
      const { untold } = yield* status();
      assert.deepEqual(kindsOf(untold), ["moved"]);
      at.service.change({ state: "closed" });
      at.service.observed = true;
      yield* wait(2);
      assert.deepEqual(kindsTold(at), [["moved", "closed"]]);
      assert.deepEqual(at.service.told[0]?.items[0], untold[0]);
    })
  );
});

test("a watch_id used again after its record is gone gives no id twice", async () => {
  const at = setup();
  const once = Effect.gen(function* watchAndMove() {
    yield* begin();
    at.service.change({
      column: at.service.told.length === 0 ? "doing" : "todo",
    });
    // The service's own version says nothing here, as with one that has none.
    at.service.version = 1;
    yield* wait(2);
  });
  await run(
    at,
    Effect.gen(function* body() {
      yield* once;
      yield* call(stateTake, { key: "w1", scope: "watches/stand-in::card" });
      yield* once;
      const ids = at.service.told.flatMap(({ event_id, items }) => [
        event_id,
        ...items.map((item) => item.event_id),
      ]);
      assert.equal(ids.length, 4);
      assert.equal(new Set(ids).size, 4);
    })
  );
});
