// Watches without an engine: what is told, when, and how a watch ends. What goes wrong meanwhile
// is in watch-faults.test.ts.
import assert from "node:assert/strict";

import { Clock, Effect } from "effect";
import { call, memoryState } from "iii-effect";
import { test } from "vitest";

import { advanceUntil } from "./support/test-worker.ts";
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

test("watch answers the state now, and a change is told once", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      const answer = yield* begin();
      assert.equal(answer.status, "active");
      assert.equal(answer.snapshot.column, "todo");
      yield* wait(3);
      assert.equal(at.service.told.length, 0);
      at.service.change({ column: "doing" });
      yield* advanceUntil(
        "the event",
        () => at.service.told.length > 0,
        "15 seconds"
      );
      yield* wait(5);
      assert.deepEqual(
        at.service.told.map(({ event_id, final_event, items }) => ({
          event_id,
          final_event,
          items,
        })),
        [
          {
            event_id: "w1/2/2",
            final_event: false,
            items: [{ event_id: "w1/1/2", kind: "moved" }],
          },
        ]
      );
    })
  );
});

test("a change nobody would act on is not told", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      at.service.change({});
      yield* wait(5);
      assert.equal(at.service.told.length, 0);
      assert.deepEqual((yield* status()).untold, []);
    })
  );
});

test("what happens while nobody observes is told once somebody does, and nothing is asked meanwhile", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      at.service.observed = false;
      yield* wait(1);
      const { looks } = at.service;
      at.service.change({ column: "doing" });
      at.service.change({ comments: 2 });
      yield* wait(20);
      assert.equal(at.service.looks, looks);
      assert.equal(at.service.told.length, 0);
      at.service.observed = true;
      yield* wait(1);
      assert.deepEqual(kindsTold(at), [["moved", "commented"]]);
    })
  );
});

test("it ends when the thing is done, with one last event", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      at.service.change({ state: "closed" });
      yield* wait(10);
      assert.deepEqual(kindsTold(at), [["closed"]]);
      assert.equal(at.service.told[0]?.final_event, true);
      assert.equal(at.service.told[0]?.stopped_because, "done");
      const now = yield* status();
      assert.equal(now.status, "completed");
      assert.equal(now.stopped_because, "done");
      const { looks } = at.service;
      yield* wait(10);
      assert.equal(at.service.looks, looks);
    })
  );
});

test("a thing that is done already is not watched", async () => {
  const at = setup();
  at.service.change({ state: "closed" });
  await run(
    at,
    Effect.gen(function* body() {
      const answer = yield* begin();
      assert.equal(answer.status, "completed");
      yield* wait(3);
      assert.equal(at.service.told.length, 0);
    })
  );
});

test("it ends at expires_at", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin("w1", 5);
      yield* wait(7);
      assert.deepEqual(
        at.service.told.map(({ final_event, items, stopped_because }) => [
          items,
          stopped_because,
          final_event,
        ]),
        [[[], "expired", true]]
      );
      assert.equal((yield* status()).status, "expired");
    })
  );
});

test("it ends without an event when nobody observes it for an hour", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      at.service.observed = false;
      yield* wait(58);
      assert.equal((yield* status()).status, "active");
      yield* wait(4);
      assert.equal((yield* status()).stopped_because, "no_observer");
      assert.equal(at.service.told.length, 0);
    })
  );
});

test("one failed look is not an end, eight in a row are", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      at.service.down = { message: "HTTP 503" };
      yield* wait(4);
      const failing = yield* status();
      assert.equal(failing.status, "active");
      assert.equal(failing.health.last_error, "HTTP 503");
      at.service.down = undefined;
      yield* wait(10);
      assert.equal((yield* status()).health.failures, 0);
      at.service.down = { message: "HTTP 503" };
      yield* wait(200);
      assert.equal((yield* status()).stopped_because, "unreadable");
      assert.deepEqual(
        at.service.told.map(({ items, stopped_because }) => [
          items,
          stopped_because,
        ]),
        [[[], "unreadable"]]
      );
    })
  );
});

test("a service that asks for time is left alone that long", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      at.service.down = { message: "HTTP 429", retry_after: 1200 };
      yield* wait(2);
      const { looks } = at.service;
      yield* wait(17);
      assert.equal(at.service.looks, looks);
      yield* wait(4);
      assert.equal(at.service.looks, looks + 1);
    })
  );
});

test("events in a row that lead nowhere end it, and progress starts the count again", async () => {
  const at = setup({ limits: { quiet: 3 } });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      for (const next of [
        { comments: 1 },
        { comments: 2 },
        { column: "doing" },
        { comments: 3 },
        { comments: 4 },
      ]) {
        at.service.change(next);
        yield* wait(2);
      }
      assert.equal((yield* status()).status, "active");
      at.service.change({ comments: 5 });
      yield* wait(2);
      assert.equal((yield* status()).stopped_because, "no_progress");
      assert.equal(at.service.told.at(-1)?.final_event, true);
    })
  );
});

test("the caller's own change is told by watch's answer, never by an event", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      at.service.change({ column: "doing" });
      const again = yield* begin();
      assert.deepEqual(kindsOf(again.untold), ["moved"]);
      yield* wait(5);
      assert.equal(at.service.told.length, 0);
    })
  );
});

test("a watch_id in use for something else, and an expiry out of range, are refused", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      for (const refused of [
        begin("w1", 600, "c2"),
        begin("w2", -1),
        begin("w3", 31 * 24 * 60),
      ]) {
        assert.equal((yield* Effect.flip(refused))._tag, "WatchRefused");
      }
      const past = yield* Effect.flip(begin("w2", -1));
      const now = new Date(yield* Clock.currentTimeMillis).toISOString();
      assert.ok(past._tag === "WatchRefused");
      assert.ok(past.reason.endsWith(`it is ${now} now`), past.reason);
      assert.equal((yield* Effect.flip(status("w2")))._tag, "WatchUnknown");
    })
  );
});

test("a thing that cannot be read starts no watch", async () => {
  const at = setup();
  at.service.down = { message: "HTTP 500" };
  await run(
    at,
    Effect.gen(function* body() {
      assert.equal((yield* Effect.flip(begin()))._tag, "WatchUnreadable");
      const unknown = yield* Effect.flip(status());
      assert.ok(unknown._tag === "WatchUnknown");
      assert.equal(unknown.code, "watch_not_found");
    })
  );
});

test("unwatch stops it without an event", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      assert.equal(
        (yield* call(card.unwatch, { watch_id: "w1" })).stopped_because,
        "unwatched"
      );
      at.service.change({ column: "doing" });
      yield* wait(5);
      assert.equal(at.service.told.length, 0);
    })
  );
});

test("two watches of one thing cost one look", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin("w1");
      yield* begin("w2");
      const { looks } = at.service;
      at.service.change({ column: "doing" });
      yield* advanceUntil(
        "both events",
        () => at.service.told.length === 2,
        "15 seconds"
      );
      assert.equal(at.service.looks, looks + 1);
    })
  );
});

test("an event the engine did not take is sent again under the same id", async () => {
  let refusals = 2;
  const at = setup({
    refuseRaise: () => {
      refusals -= 1;
      return refusals >= 0;
    },
  });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      at.service.change({ column: "doing" });
      yield* wait(10);
      assert.deepEqual(
        at.service.told.map(({ event_id }) => event_id),
        ["w1/2/2"]
      );
    })
  );
});

test("a restart tells nothing twice and loses nothing", async () => {
  const state = memoryState();
  const first = setup({ state });
  await run(
    first,
    Effect.gen(function* body() {
      yield* begin();
      first.service.change({ column: "doing" });
      yield* wait(3);
      assert.equal(first.service.told.length, 1);
    })
  );
  const second = setup({ state });
  second.service.change({ column: "doing" });
  await run(
    second,
    Effect.gen(function* body() {
      yield* wait(3);
      assert.equal(second.service.told.length, 0);
      second.service.change({ column: "review" });
      yield* wait(3);
      assert.deepEqual(kindsTold(second), [["moved"]]);
      // Neither an event nor an item has an id the first run gave.
      const given = [first, second].flatMap(({ service }) =>
        service.told.flatMap(({ event_id, items }) => [
          event_id,
          ...items.map((item) => item.event_id),
        ])
      );
      assert.equal(new Set(given).size, 4);
    })
  );
});
