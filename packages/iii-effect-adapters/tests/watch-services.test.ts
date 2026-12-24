// What a service does to the watches on it: slow, silent, broken, down, or asking for time.
import assert from "node:assert/strict";

import { Clock, Effect } from "effect";
import { test } from "vitest";

import { waitAfter } from "../src/watch-due.ts";
import { restAfter } from "../src/watch-rest.ts";
import { begin, kindsTold, run, setup, status, wait } from "./support/watch.ts";

test("a chat that comes and goes does not cut short the wait a service asked for", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      at.service.down = { message: "HTTP 429", retry_after: 1200 };
      yield* wait(2);
      const { looks } = at.service;
      for (let turn = 0; turn < 4; turn += 1) {
        at.service.observed = false;
        yield* wait(1);
        at.service.observed = true;
        yield* wait(1);
      }
      assert.equal(at.service.looks, looks);
    })
  );
});

test("one thing that breaks the worker's look leaves the other watches alone", async () => {
  let breaks = false;
  const at = setup({
    duringLook: (thing) =>
      breaks && thing === "bad"
        ? Effect.die(new Error("no such field"))
        : Effect.void,
  });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin("w1", 600, "bad");
      yield* begin("w2", 600, "good");
      breaks = true;
      at.service.change({ column: "doing" });
      yield* wait(4);
      assert.deepEqual(
        at.service.told.map(({ watch_id }) => watch_id),
        ["w2"]
      );
      const { health } = yield* status("w1");
      assert.ok(health.failures > 0);
      assert.equal(health.last_error?.includes("no such field"), false);
    })
  );
});

test("a slow pass is not overtaken by the next tick", async () => {
  let slow = false;
  const running: string[] = [];
  let most = 0;
  let isTwice = false;
  const at = setup({
    duringLook: (thing) =>
      slow
        ? Effect.gen(function* takeLong() {
            isTwice ||= running.includes(thing);
            running.push(thing);
            most = Math.max(most, running.length);
            yield* Effect.sleep("25 seconds");
            running.splice(running.indexOf(thing), 1);
          })
        : Effect.void,
  });
  at.service.filter = { "input.watch_id": { $prefix: "w" } };
  await run(
    at,
    Effect.gen(function* body() {
      const watched = ["1", "2", "3", "4", "5"];
      for (const n of watched) {
        yield* begin(`w${n}`, 600, `c${n}`);
      }
      slow = true;
      at.service.change({ column: "doing" });
      yield* wait(6);
      // What is being read now ends before the test does.
      slow = false;
      yield* wait(1);
      assert.equal(isTwice, false);
      assert.equal(most, 4);
      const ids = at.service.told.map(({ event_id }) => event_id);
      assert.equal(new Set(ids).size, ids.length);
      assert.equal(ids.length, watched.length);
    })
  );
});

test("two chats on one thing cost one look, and both leave the service alone when asked", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin("w1");
      yield* wait(0.5);
      yield* begin("w2");
      let from = at.service.looks;
      yield* wait(10);
      assert.ok(at.service.looks - from <= 10, `${at.service.looks - from}`);
      at.service.down = { message: "HTTP 429", retry_after: 1200, status: 429 };
      yield* wait(2);
      from = at.service.looks;
      yield* wait(10);
      assert.equal(at.service.looks, from);
    })
  );
});

test("a look that never answers holds up nobody else", async () => {
  let hangs = false;
  const at = setup({
    duringLook: (thing) =>
      hangs && thing === "bad" ? Effect.never : Effect.void,
  });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin("w1", 600, "bad");
      yield* begin("w2", 600, "good");
      hangs = true;
      at.service.change({ column: "doing" });
      yield* wait(5);
      assert.deepEqual(
        at.service.told.map(({ watch_id }) => watch_id),
        ["w2"]
      );
      const { health } = yield* status("w1");
      assert.equal(health.last_error, "no answer within 30s");
    })
  );
});

test("watch does not ask a service that wants to be left alone", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      at.service.down = { message: "HTTP 429", retry_after: 1200, status: 429 };
      yield* begin().pipe(Effect.flip);
      const { looks } = at.service;
      const refused = yield* begin().pipe(Effect.flip);
      assert.equal(refused._tag, "WatchUnreadable");
      assert.equal(at.service.looks, looks);
      at.service.down = undefined;
      yield* wait(21);
      assert.equal((yield* begin()).status, "active");
    })
  );
});

test("a service that wants to be left alone is not asked which account it is either", async () => {
  let pins = 0;
  const at = setup({
    pin: () =>
      Effect.suspend(() => {
        pins += 1;
        return Effect.fail({ message: "HTTP 429", retry_after: 1200 });
      }),
  });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin().pipe(Effect.flip);
      const refused = yield* begin().pipe(Effect.flip);
      assert.equal(refused._tag, "WatchUnreadable");
      assert.equal(pins, 1);
    })
  );
});

test("a look goes on from the newest one of all chats, also of one that is away or new", async () => {
  const at = setup();
  const hear = (...ids: readonly string[]) => {
    at.service.filter = { "input.watch_id": { $in: ids } };
  };
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin("w1");
      yield* begin("w2");
      hear("w2");
      at.service.change({ column: "doing" });
      yield* wait(3);
      // The first chat is back, and the second in its turn.
      hear("w1");
      yield* wait(2);
      assert.equal(at.service.before.at(-1), "doing");
      yield* begin("w3");
      assert.equal(at.service.before.at(-1), "doing");
    })
  );
});

test("a refusal holds every watch of the account, for as long as the service asked", async () => {
  const at = setup({ quota: { of: () => "work", until: new Map() } });
  const things = ["1", "2", "3", "4", "5", "6"];
  await run(
    at,
    Effect.gen(function* body() {
      for (const n of things) {
        yield* begin(`w${n}`, 600, `c${n}`);
      }
      at.service.filter = { "input.watch_id": { $prefix: "w" } };
      at.service.down = { message: "HTTP 429", retry_after: 1200, status: 429 };
      const { looks } = at.service;
      yield* wait(15);
      // At most the four that were asked at the same moment.
      assert.ok(at.service.looks - looks <= 4, `${at.service.looks - looks}`);
      assert.equal(
        (yield* begin("w9", 600, "c9").pipe(Effect.flip))._tag,
        "WatchUnreadable"
      );
      at.service.down = undefined;
      at.service.change({ column: "doing" });
      yield* wait(10);
      assert.equal(
        new Set(at.service.told.map((one) => one.watch_id)).size,
        things.length
      );
    })
  );
});

for (const { because, down } of [
  { down: { message: "HTTP 429", retry_after: 60, status: 429 } },
  { down: { message: "HTTP 503", status: 503 } },
  { down: { _tag: "CallFailed", message: "no answer" } },
  { because: "unreadable", down: { message: "HTTP 403", status: 403 } },
]) {
  test(`a service that says ${down.message} ${because === undefined ? "is waited for" : "ends the watch"}`, async () => {
    const at = setup({ limits: { failures: 2 } });
    await run(
      at,
      Effect.gen(function* body() {
        yield* begin();
        at.service.down = down;
        yield* wait(20);
        const now = yield* status();
        assert.equal(now.stopped_because, because);
        if (because !== undefined) {
          return;
        }
        assert.equal(now.health.last_error, down.message);
        at.service.down = undefined;
        at.service.change({ column: "doing" });
        yield* wait(35);
        assert.deepEqual(kindsTold(at), [["moved"]]);
      })
    );
  });
}

const REFUSED = { message: "HTTP 429", retry_after: 1200, status: 429 };

test("a wait counts for the account a call means, whether it names it or not", async () => {
  let pins = 0;
  const at = setup({
    pin: () =>
      Effect.sync(() => {
        pins += 1;
      }),
    // Without an account it is c1's, as a service's default account is.
    quota: { of: ({ card_id }) => card_id, until: new Map() },
    withAccount: ({ card_id }) => ({
      card_id: card_id === "default" ? "c1" : card_id,
    }),
  });
  await run(
    at,
    Effect.gen(function* body() {
      at.service.down = REFUSED;
      for (const named of ["default", "c1", "default"]) {
        assert.equal(
          (yield* begin("w1", 600, named).pipe(Effect.flip))._tag,
          "WatchUnreadable"
        );
      }
      assert.equal(pins, 1);
      assert.equal(at.service.looks, 1);
      at.service.down = undefined;
      assert.equal((yield* begin("w2", 600, "c2")).status, "active");
    })
  );
});

test("a watch held because another one was refused says so in its health", async () => {
  const at = setup({ quota: { of: () => "work", until: new Map() } });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin("w1", 600, "c1");
      yield* wait(0.5);
      yield* begin("w2", 600, "c2");
      at.service.down = REFUSED;
      yield* wait(5);
      const [refused, held] = [yield* status("w1"), yield* status("w2")];
      assert.equal(refused.health.last_error, "HTTP 429");
      assert.match(
        held.health.last_error ?? "",
        /^the service asked to be left alone for \d+ more seconds$/u
      );
      assert.equal(held.health.failures, 0);
      at.service.down = undefined;
      yield* wait(20);
      assert.equal((yield* status("w2")).health.last_error, undefined);
    })
  );
});

test("an account always over its limit still has each of its things read", async () => {
  // Three looks a minute are answered, and six things are watched.
  const allowed = 3;
  const read = new Map<string, number>();
  let minute = -1;
  let asked = 0;
  let isLimited = false;
  const at: ReturnType<typeof setup> = setup({
    duringLook: (thing) =>
      Effect.gen(function* limitLooks() {
        const now = yield* Clock.currentTimeMillis;
        if (Math.floor(now / 60_000) !== minute) {
          minute = Math.floor(now / 60_000);
          asked = 0;
        }
        asked += 1;
        const isRefused = isLimited && asked > allowed;
        at.service.down = isRefused
          ? { ...REFUSED, retry_after: 60 - Math.floor((now % 60_000) / 1000) }
          : undefined;
        if (!isRefused) {
          read.set(thing, (read.get(thing) ?? 0) + 1);
        }
      }),
    quota: { of: () => "work", until: new Map() },
  });
  at.service.filter = { "input.watch_id": { $prefix: "w" } };
  const things = ["1", "2", "3", "4", "5", "6"];
  await run(
    at,
    Effect.gen(function* body() {
      for (const n of things) {
        yield* begin(`w${n}`, 600, `c${n}`);
      }
      isLimited = true;
      read.clear();
      at.service.change({ column: "doing" });
      yield* wait(15);
      assert.equal(read.size, things.length, JSON.stringify([...read]));
      assert.equal(
        new Set(at.service.told.map(({ watch_id }) => watch_id)).size,
        things.length
      );
    })
  );
});

test("a service that asks for years is asked again after a day", () => {
  const day = 24 * 60 * 60;
  const failure = { message: "HTTP 429", retry_after: 999_999_999 };
  assert.equal(restAfter(failure), day * 1000);
  assert.equal(waitAfter(failure, 1, 60_000), day * 1000);
  assert.equal(restAfter({ ...failure, retry_after: 1200 }), 1_200_000);
});
