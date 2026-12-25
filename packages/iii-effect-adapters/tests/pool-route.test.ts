import assert from "node:assert/strict";

import { Deferred, Effect, Fiber } from "effect";
import { test } from "vitest";

import { pass, seen, withOffice } from "./support/office-route.ts";
import type { Address, Office } from "./support/office-route.ts";

const silent = { ...seen, ok: false, address_seen: null, direct_address: null };
const wrong = { ...seen, ok: false, address_seen: "192.0.2.77" };
const own = { ...seen, ok: false, direct_address: "192.0.2.1" };

const many = (count: number, one: Effect.Effect<boolean>) =>
  Effect.all(
    Array.from({ length: count }, () => one),
    { concurrency: "unbounded" }
  );
const all = (answers: readonly boolean[]) => answers.every(Boolean);
const none = (answers: readonly boolean[]) => !answers.some(Boolean);

test("the page is asked every five seconds, however many requests there are", async () => {
  await withOffice(({ answer, count, ready, connect }) =>
    Effect.gen(function* serveMany() {
      assert.equal(yield* ready, true);
      answer.verify = Effect.as(Effect.sleep("300 millis"), seen);
      assert.ok(all(yield* many(100, connect)));
      assert.ok(all(yield* many(100, ready)));
      assert.equal(count.verify, 1);
      for (let second = 0; second < 60; second += 1) {
        assert.ok(all(yield* many(5, connect)));
        assert.equal(yield* ready, true);
        yield* pass(1);
      }
      assert.equal(count.verify, 13);
      assert.equal(count.through, 400);
    })
  );
});

test("fetches that hang or bring nothing cost no request, two in a row included", async () => {
  await withOffice(({ answer, count, ready, connect, told }) =>
    Effect.gen(function* loseSome() {
      assert.equal(yield* ready, true);
      const lost = new Set([2, 5, 6, 9, 10, 14]);
      answer.verify = Effect.suspend(() => {
        if (!lost.has(count.verify)) {
          return Effect.succeed(seen);
        }
        return count.verify % 2 === 0 ? Effect.never : Effect.succeed(silent);
      });
      while (count.verify < 20) {
        assert.equal(yield* connect, true, `after fetch ${count.verify}`);
        assert.equal(yield* ready, true, `after fetch ${count.verify}`);
        yield* pass(1);
      }
      assert.ok(told.every((what) => what === undefined));
    })
  );
});

test("a page that never answers is asked at most every three seconds, three at a time", async () => {
  await withOffice(({ answer, count, ready, connect, told }) =>
    Effect.gen(function* hang() {
      assert.equal(yield* ready, true);
      let open = 0;
      let most = 0;
      answer.verify = Effect.suspend(() => {
        open += 1;
        most = Math.max(most, open);
        return Effect.sleep("30 seconds").pipe(
          Effect.as(silent),
          Effect.ensuring(
            Effect.sync(() => {
              open -= 1;
            })
          )
        );
      });
      yield* pass(14);
      assert.equal(yield* connect, true);
      yield* pass(1);
      // Nobody starts a fetch of their own, and nothing opens on the old proof.
      const before = count.verify;
      const waiting = yield* Effect.forkChild(many(20, ready));
      yield* pass(4);
      assert.ok(none(yield* Fiber.join(waiting)));
      assert.equal(told.at(-1), "checking");
      assert.ok(count.verify - before <= 1);
      yield* pass(60);
      assert.equal(told.at(-1), "address_check");
      assert.equal(most, 3);
      assert.ok(count.verify <= 1 + 80 / 3, `${count.verify} fetches`);
      assert.equal(yield* connect, false);
    })
  );
});

test("a proof counts from the start of its fetch, for fifteen seconds", async () => {
  await withOffice(({ answer, ready, connect }) =>
    Effect.gen(function* answerLate() {
      assert.equal(yield* ready, true);
      // Asked at second 5, answered at 11. The later ones bring nothing.
      const late = yield* Deferred.make<Address>();
      answer.verify = Deferred.await(late);
      yield* pass(5);
      answer.verify = Effect.succeed(silent);
      yield* pass(6);
      yield* Deferred.succeed(late, seen);
      yield* pass(8);
      assert.equal(yield* connect, true);
      yield* pass(1);
      assert.equal(yield* connect, false);
      assert.equal(yield* ready, false);
    })
  );
});

test("a wrong address ends the proof at once, also beside a fetch that is still open", async () => {
  await Promise.all(
    [wrong, own].map(async (bad) => {
      await withOffice(({ answer, ready, connect, told }) =>
        Effect.gen(function* changeAddress() {
          assert.equal(yield* ready, true);
          const open = yield* Deferred.make<Address>();
          answer.verify = Deferred.await(open);
          yield* pass(5);
          assert.equal(yield* connect, true);
          answer.verify = Effect.succeed(bad);
          yield* pass(3);
          assert.equal(yield* connect, false);
          assert.equal(yield* ready, false);
          assert.equal(told.at(-1), undefined);
          // The one asked before it may not bring the proof back.
          yield* Deferred.succeed(open, seen);
          yield* pass(1);
          assert.equal(yield* connect, false);
          answer.verify = Effect.succeed(seen);
          yield* pass(3);
          assert.equal(yield* connect, true);
        })
      );
    })
  );
});

test("an address that changes while the line stays up is found within six seconds", async () => {
  await withOffice(({ answer, ready, connect }) =>
    Effect.gen(function* change() {
      assert.equal(yield* ready, true);
      yield* pass(1);
      answer.verify = Effect.succeed(wrong);
      let open = 0;
      while (yield* connect) {
        open += 1;
        yield* pass(1);
      }
      assert.ok(open <= 6, `${open} seconds`);
      yield* pass(11);
      assert.equal(yield* connect, false);
      answer.verify = Effect.succeed(seen);
      yield* pass(3);
      assert.equal(yield* connect, true);
    })
  );
});

const breaks: readonly [
  string,
  (office: Office) => Office["answer"]["status"],
][] = [
  ["the line is down", ({ up }) => Effect.succeed({ ...up, up: false })],
  [
    "the gate is not held",
    ({ up }) =>
      Effect.succeed({ ...up, listening: { socks: false, http: null } }),
  ],
  ["the worker is away", () => Effect.fail("away")],
];

test("one bad status ends the proof, even when the line looks the same again", async () => {
  await Promise.all(
    breaks.map(async ([name, broken]) => {
      await withOffice((office) =>
        Effect.gen(function* flicker() {
          const { answer, count, ready, connect, up } = office;
          assert.equal(yield* ready, true, name);
          const open = yield* Deferred.make<Address>();
          answer.verify = Deferred.await(open);
          yield* pass(5);
          assert.equal(count.verify, 2, name);
          answer.status = broken(office);
          assert.equal(yield* connect, false, name);
          answer.status = Effect.succeed(up);
          // Asked before the gap: it proves nothing after it.
          answer.verify = Effect.never;
          yield* Deferred.succeed(open, seen);
          const waiting = yield* Effect.forkChild(ready);
          yield* pass(2);
          assert.equal(count.verify, 3, name);
          yield* pass(2);
          assert.equal(yield* Fiber.join(waiting), false, name);
          assert.equal(count.through, 0, name);
        })
      );
    })
  );
});

test("another exit or a new start of the line needs a proof of its own", async () => {
  await withOffice(({ answer, count, ready, connect, up }) =>
    Effect.gen(function* move() {
      assert.equal(yield* ready, true);
      const backup = { name: "second", online: true, in_use: true };
      const lines: readonly [typeof up, Address][] = [
        [{ ...up, since: 2 }, seen],
        [
          { ...up, since: 2, exit_node: backup },
          { ...seen, exit_node: "second", address_seen: "192.0.2.3" },
        ],
      ];
      for (const [line, address] of lines) {
        const before = count.verify;
        answer.status = Effect.succeed(line);
        const open = yield* Deferred.make<Address>();
        answer.verify = Deferred.await(open);
        const waiting = yield* Effect.forkChild(connect);
        yield* pass(2);
        const { through } = count;
        assert.equal(count.verify, before + 1);
        yield* Deferred.succeed(open, address);
        assert.equal(yield* Fiber.join(waiting), true);
        assert.equal(count.through, through + 1);
      }
    })
  );
});

test("a flicker that many see at once leads to one fetch", async () => {
  await withOffice(({ answer, count, ready, connect, up }) =>
    Effect.gen(function* flicker() {
      assert.equal(yield* ready, true);
      yield* pass(1);
      assert.equal(count.verify, 1);
      // Every second answer says down, so they void it in turns.
      answer.status = Effect.suspend(() =>
        Effect.succeed({ ...up, up: count.status % 2 === 0 })
      );
      yield* many(56, ready).pipe(
        Effect.timeoutOption("1 millis"),
        Effect.forkChild
      );
      yield* many(56, connect).pipe(Effect.forkChild);
      yield* Effect.yieldNow.pipe(Effect.repeat({ times: 500 }));
      answer.status = Effect.succeed(up);
      yield* pass(1);
      assert.equal(count.verify, 2);
      assert.ok(all(yield* many(56, connect)));
      assert.ok(all(yield* many(56, ready)));
      assert.equal(count.verify, 2);
    })
  );
});

test("a line that is down for a second serves again without anybody's help", async () => {
  await withOffice(({ answer, ready, connect, told, up }) =>
    Effect.gen(function* drop() {
      assert.equal(yield* ready, true);
      answer.status = Effect.succeed({ ...up, up: false });
      assert.equal(yield* ready, false);
      assert.equal(told.at(-1), "office_route");
      assert.equal(yield* connect, false);
      yield* pass(1);
      answer.status = Effect.succeed({ ...up, since: 2 });
      yield* pass(1);
      assert.equal(yield* ready, true);
      assert.equal(yield* connect, true);
    })
  );
});

test("before its first proof nothing opens, and it opens with it", async () => {
  const first = Deferred.makeUnsafe<Address>();
  await withOffice(
    ({ count, connect, ready }) =>
      Effect.gen(function* begin() {
        const waiting = yield* Effect.forkChild(
          Effect.all([many(10, connect), many(10, ready)], { concurrency: 2 })
        );
        yield* pass(2);
        assert.equal(count.verify, 1);
        assert.equal(count.through, 0);
        yield* Deferred.succeed(first, seen);
        const [connected, open] = yield* Fiber.join(waiting);
        assert.ok(all(connected) && all(open));
        assert.equal(count.verify, 1);
      }),
    { verify: Deferred.await(first) }
  );
});

test("a proof that ends while the gate is being reached opens nothing", async () => {
  await withOffice(({ answer, count, ready, connect, up }) =>
    Effect.gen(function* race() {
      assert.equal(yield* ready, true);
      let looks = 0;
      // The connection's first look passes. The line has restarted at its second.
      answer.status = Effect.suspend(() => {
        looks += 1;
        return Effect.succeed({ ...up, since: looks > 1 ? 2 : 1 });
      });
      assert.equal(yield* connect, false);
      assert.equal(count.through, 0);
    })
  );
});

test("readiness with a proof looks at the line and the lease once, a connection twice", async () => {
  await withOffice(({ count, ready, connect }) =>
    Effect.gen(function* countLooks() {
      assert.equal(yield* ready, true);
      const before = count.status;
      assert.equal(yield* ready, true);
      assert.equal(count.status, before + 1);
      assert.equal(yield* connect, true);
      assert.equal(count.status, before + 3);
    })
  );
});
