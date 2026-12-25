import assert from "node:assert/strict";

import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import type { egressStatus, egressVerify } from "../src/egress-contracts.ts";
import type { RouteAway } from "../src/pool-egress.ts";
import { during, pass, seen, withOffice } from "./support/office-route.ts";

type Status = typeof egressStatus.output.Type;
const down = { up: false };
const silent = { ...seen, ok: false, address_seen: null, direct_address: null };

test("only the route worker's own word names something outside", async () => {
  await withOffice(({ answer, ready, told, up }) =>
    Effect.gen(function* readEach() {
      const cases: readonly [
        string,
        Partial<Status>,
        Partial<typeof egressVerify.output.Type>,
        RouteAway | undefined,
      ][] = [
        ["route down", down, {}, "office_route"],
        [
          "exit offline",
          {
            ...down,
            exit_node: { name: "first", online: false, in_use: true },
          },
          {},
          "office_route",
        ],
        ["page away", {}, silent, "address_check"],
        ["no direct answer", {}, { direct_address: null }, "address_check"],
        // Everything below is broken, set up wrong or unsafe. Never an outage.
        ["daemon gone", { ...down, daemon: false }, {}, undefined],
        ["daemon not said", { ...down, daemon: null }, {}, undefined],
        [
          "ports not held",
          { ...down, listening: { socks: false, http: null } },
          {},
          undefined,
        ],
        [
          "other port",
          { ...down, proxy: "socks5h://127.0.0.1:1" },
          {},
          undefined,
        ],
        ["other route", { ...down, route: "other" }, {}, undefined],
        [
          "unknown exit",
          {
            ...down,
            exit_node: { name: "third", online: false, in_use: true },
          },
          {},
          undefined,
        ],
        ["no exit", { ...down, exit_node: null }, {}, undefined],
        [
          "wrong address",
          {},
          { ok: false, address_seen: "192.0.2.77" },
          undefined,
        ],
        [
          "wrong address, no direct one",
          {},
          { ok: false, address_seen: "192.0.2.77", direct_address: null },
          undefined,
        ],
        [
          "this machine's own address",
          {},
          { ok: false, direct_address: "192.0.2.1" },
          undefined,
        ],
        ["other exit", {}, { ...silent, exit_node: "second" }, undefined],
      ];
      for (const [name, status, verify, expected] of cases) {
        answer.status = Effect.succeed({ ...up, ...status });
        answer.verify = Effect.succeed({ ...seen, ...verify });
        // The last case's proof has ended by then.
        yield* pass(16);
        assert.equal(yield* ready, false, name);
        assert.equal(told.at(-1), expected, name);
      }
      answer.status = Effect.succeed({ ...up, ...down });
      yield* ready;
      assert.equal(told.at(-1), "office_route");
      answer.status = Effect.succeed(up);
      answer.verify = Effect.succeed(seen);
      yield* pass(4);
      assert.equal(yield* ready, true);
      assert.equal(told.at(-1), undefined);
    })
  );
});

test("a failing route worker or lease says nothing about the outside", async () => {
  await withOffice(({ answer, ready, restart, told, up }) =>
    Effect.gen(function* failEach() {
      yield* pass(1);
      restart();
      answer.verify = Effect.die("broken");
      assert.equal(yield* during(1, ready), false);
      answer.verify = Effect.succeed(seen);
      answer.status = Effect.die("broken");
      assert.equal(yield* ready, false);
      answer.status = Effect.succeed(up);
      answer.lease = Effect.fail("lost");
      assert.equal(yield* ready, false);
      assert.deepEqual(told, [undefined, undefined, undefined]);
    })
  );
});

const wrong = { ...seen, ok: false, address_seen: "192.0.2.77" };
const own = { ...seen, ok: false, direct_address: "192.0.2.1" };

test("a check that is cut names nothing until the route worker has answered", async () => {
  const late: readonly [
    string,
    Effect.Effect<typeof seen>,
    RouteAway | undefined,
  ][] = [
    ["no page", Effect.succeed(silent), "address_check"],
    ["the right address, late", Effect.succeed(seen), "address_check"],
    ["a wrong address", Effect.succeed(wrong), undefined],
    ["this machine's own", Effect.succeed(own), undefined],
    ["a worker that fails", Effect.die("broken"), undefined],
  ];
  await Promise.all(
    late.map(async ([name, end, expected]) => {
      await withOffice(({ answer, ready, restart, told }) =>
        Effect.gen(function* answerLate() {
          yield* pass(1);
          restart();
          const release = yield* Deferred.make<undefined>();
          const answered = yield* Deferred.make<undefined>();
          answer.verify = Deferred.await(release).pipe(
            Effect.andThen(end),
            Effect.ensuring(Deferred.succeed(answered, undefined))
          );
          // Readiness itself is cut after five seconds. Two checks overlap.
          const both = Effect.all([ready, ready], { concurrency: 2 });
          assert.deepEqual(yield* during(4, both), [false, false], name);
          assert.deepEqual(told, ["checking", "checking"], name);
          yield* Deferred.succeed(release, undefined);
          yield* Deferred.await(answered);
          yield* Effect.yieldNow.pipe(
            Effect.repeat({ until: () => told.length > 2, times: 1000 })
          );
          assert.deepEqual(told.slice(2), [expected], name);
        })
      );
    })
  );
});

test("a cut before the worker was asked says nothing about the outside", async () => {
  await Promise.all(
    (["lease", "status"] as const).map(async (step) => {
      await withOffice(({ answer, ready, told }) =>
        Effect.gen(function* hang() {
          yield* pass(1);
          answer[step] = Effect.never;
          assert.equal(yield* during(4, ready), false);
          assert.deepEqual(told, [undefined], step);
        })
      );
    })
  );
});

test("a slow answer keeps the route open and is still reported", async () => {
  await withOffice(({ answer, ready, restart, told }) =>
    Effect.gen(function* answerLate() {
      yield* pass(1);
      restart();
      answer.verify = Effect.as(Effect.sleep("1200 millis"), seen);
      assert.equal(yield* during(3, ready), true);
      assert.deepEqual(told, ["slow"]);
    })
  );
});

test("a cut after a slow page and the right address is the page's, after a quick one it is not", async () => {
  await Promise.all(
    ([1200, 0] as const).map(async (took) => {
      await withOffice(({ answer, ready, restart, told }) =>
        Effect.gen(function* cutAtTheEnd() {
          yield* pass(1);
          // The next look at the line is half a second away.
          yield* TestClock.adjust("500 millis");
          restart();
          answer.verify = Effect.sleep(took).pipe(
            Effect.map(() => {
              // Only the last look at the lease hangs.
              answer.lease = Effect.never;
              return seen;
            })
          );
          assert.equal(yield* during(4, ready), false);
          assert.deepEqual(told, [took > 0 ? "address_check" : undefined]);
        })
      );
    })
  );
});

test("an older check never replaces what a newer one found", async () => {
  await withOffice(({ answer, ready, restart, told, up }) =>
    Effect.gen(function* overlap() {
      yield* pass(1);
      restart();
      const asked = yield* Deferred.make<undefined>();
      const release = yield* Deferred.make<undefined>();
      answer.verify = Deferred.succeed(asked, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.as(seen)
      );
      const { status } = answer;
      const older = yield* Effect.forkChild(ready);
      yield* pass(1);
      yield* Deferred.await(asked);
      answer.status = Effect.succeed({ ...up, ...down });
      assert.equal(yield* ready, false);
      // Its last look at the route must still find it as it was.
      answer.status = status;
      yield* Deferred.succeed(release, undefined);
      yield* pass(1);
      assert.equal(yield* Fiber.join(older), true);
      assert.deepEqual(told, ["office_route"]);
    })
  );
});
