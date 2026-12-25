import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";

import { Clock, Deferred, Effect, Fiber, Layer, Option } from "effect";
import { implement, serve } from "iii-effect";
import { test } from "vitest";

import { egressStatus, egressVerify } from "../src/egress-contracts.ts";
import { serveEgress } from "../src/pool-egress.ts";
import type { RouteAway } from "../src/pool-egress.ts";
import { testWorker } from "./support/test-worker.ts";

const route = "office";
const port = 19_080;
const up: typeof egressStatus.output.Type = {
  route,
  up: true,
  daemon: true,
  proxy: `socks5h://127.0.0.1:${port}`,
  listening: { socks: true, http: null },
  since: 1,
  exit_node: { name: "first", online: true, in_use: true },
};
const seen: typeof egressVerify.output.Type = {
  route,
  ok: true,
  expected_by: "list",
  exit_node: "first",
  address_seen: "192.0.2.1",
  direct_address: "192.0.2.9",
};

const exercise = async (
  body: (gate: {
    readonly answer: {
      status: Effect.Effect<typeof up>;
      verify: Effect.Effect<typeof seen>;
      lease: Effect.Effect<void, string>;
    };
    readonly ready: Effect.Effect<boolean>;
    readonly told: (RouteAway | "slow" | "checking" | undefined)[];
    readonly skip: (nanos: bigint) => void;
  }) => Effect.Effect<void>
) => {
  const directory = mkdtempSync("/tmp/away-");
  try {
    const lease: Effect.Effect<void, string> = Effect.void;
    const answer = {
      status: Effect.succeed(up),
      verify: Effect.succeed(seen),
      lease,
    };
    const stock = serve(
      implement(egressStatus, () => Effect.suspend(() => answer.status)),
      implement(egressVerify, () => Effect.suspend(() => answer.verify))
    ).pipe(Layer.provideMerge(testWorker()));
    await Effect.runPromise(
      Effect.gen(function* serveGate() {
        const real = yield* Clock.Clock;
        let skipped = 0n;
        const monotonic = () => real.monotonicTimeNanosUnsafe() + skipped;
        const clock: Clock.Clock = {
          currentTimeMillisUnsafe: () => real.currentTimeMillisUnsafe(),
          currentTimeMillis: real.currentTimeMillis,
          currentTimeNanosUnsafe: () => real.currentTimeNanosUnsafe(),
          currentTimeNanos: real.currentTimeNanos,
          monotonicTimeNanosUnsafe: monotonic,
          monotonicTimeNanos: Effect.sync(monotonic),
          sleep: (duration) => real.sleep(duration),
        };
        const told: (RouteAway | "slow" | "checking" | undefined)[] = [];
        const { ready } = yield* serveEgress({
          socket: path.join(directory, "gate"),
          route,
          port,
          hosts: ["service.example"],
          exits: { first: ["192.0.2.1"], second: ["192.0.2.3"] },
          check: Effect.suspend(() => answer.lease),
          onAway: (what) => {
            told.push(what);
          },
        }).pipe(Effect.provideService(Clock.Clock, clock));
        yield* body({
          answer,
          ready,
          told,
          skip: (nanos) => {
            skipped += nanos;
          },
        });
      }).pipe(Effect.scoped, Effect.provide(stock))
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

const down = { ...up, up: false };
const silent = { ...seen, ok: false, address_seen: null, direct_address: null };

test("only the route worker's own word names something outside", async () => {
  await exercise(({ answer, ready, told }) =>
    Effect.gen(function* readEach() {
      const cases: readonly [
        string,
        Partial<typeof up>,
        Partial<typeof seen>,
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
        assert.equal(yield* ready, false, name);
        assert.equal(told.at(-1), expected, name);
      }
      answer.status = Effect.succeed(down);
      yield* ready;
      assert.equal(told.at(-1), "office_route");
      answer.status = Effect.succeed(up);
      answer.verify = Effect.succeed(seen);
      assert.equal(yield* ready, true);
      assert.equal(told.at(-1), undefined);
    })
  );
});

test("a failing route worker or lease says nothing about the outside", async () => {
  await exercise(({ answer, ready, told }) =>
    Effect.gen(function* failEach() {
      answer.verify = Effect.die("broken");
      assert.equal(yield* ready, false);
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
      await exercise(({ answer, ready, told }) =>
        Effect.gen(function* answerLate() {
          const release = yield* Deferred.make<undefined>();
          const answered = yield* Deferred.make<undefined>();
          answer.verify = Deferred.await(release).pipe(
            Effect.andThen(end),
            Effect.ensuring(Deferred.succeed(answered, undefined))
          );
          // Readiness itself is cut after five seconds. Two checks overlap.
          const open = yield* Effect.all([ready, ready], {
            concurrency: 2,
          }).pipe(Effect.timeoutOption(5000));
          assert.deepEqual(open, Option.some([false, false]), name);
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
      await exercise(({ answer, ready, told }) =>
        Effect.gen(function* hang() {
          answer[step] = Effect.never;
          assert.equal(yield* ready, false);
          assert.deepEqual(told, [undefined], step);
        })
      );
    })
  );
});

test("a slow answer keeps the route open and is still reported", async () => {
  await exercise(({ answer, ready, told, skip }) =>
    Effect.gen(function* answerLate() {
      answer.verify = Effect.sync(() => {
        skip(1_200_000_000n);
        return seen;
      });
      assert.equal(yield* ready, true);
      assert.deepEqual(told, ["slow"]);
    })
  );
});

test("a cut after a slow page and the right address is the page's, after a quick one it is not", async () => {
  await Promise.all(
    ([1_200_000_000n, 0n] as const).map(async (took) => {
      await exercise(({ answer, ready, told, skip }) =>
        Effect.gen(function* cutAtTheEnd() {
          answer.verify = Effect.sync(() => {
            skip(took);
            // Only the last look at the lease hangs.
            answer.lease = Effect.never;
            return seen;
          });
          assert.equal(yield* ready, false);
          assert.deepEqual(told, [took > 0n ? "address_check" : undefined]);
        })
      );
    })
  );
});

test("an older check never replaces what a newer one found", async () => {
  await exercise(({ answer, ready, told }) =>
    Effect.gen(function* overlap() {
      const asked = yield* Deferred.make<undefined>();
      const release = yield* Deferred.make<undefined>();
      answer.verify = Deferred.succeed(asked, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.as(seen)
      );
      const older = yield* Effect.forkChild(ready);
      yield* Deferred.await(asked);
      answer.status = Effect.succeed(down);
      assert.equal(yield* ready, false);
      // Its last look at the route must still find it as it was.
      answer.status = Effect.succeed(up);
      yield* Deferred.succeed(release, undefined);
      assert.equal(yield* Fiber.join(older), true);
      assert.deepEqual(told, ["office_route"]);
    })
  );
});
