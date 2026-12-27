// A mark names a record. It never opens a slot: every check of an ordinary
// read runs first, and only the writer's own read vouches.
import "iii-effect/private";
import assert from "node:assert/strict";

import { Clock, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { testLayer, waitFor } from "iii-effect";
import { test } from "vitest";

import {
  markWith,
  recordMarks,
  RecordUnread,
} from "../src/proxy/vault-marks.ts";
import { readUnlessKnown } from "../src/proxy/vault-records.ts";
import {
  accountsNamed,
  countingStore,
  openWriter,
  pass,
  run,
  sealed,
} from "./vault-store-fixture.ts";

const account = "account-1";
const opened = Effect.gen(function* open() {
  const store = countingStore([account]);
  const pool = yield* openWriter([account], store);
  assert.equal(yield* pool.ready, true);
  yield* pool.inventory;
  const record = store.valueNow(account) ?? "";
  return { store, pool, record, known: pool.mark(record) };
});
type Opened = Effect.Success<typeof opened>;
const check = async (body: (given: Opened) => Effect.Effect<void, unknown>) => {
  await run(
    opened.pipe(
      Effect.flatMap(body),
      Effect.scoped,
      Effect.provide(TestClock.layer())
    )
  );
};

// The same vector is in examples/cliproxy/known_test.go.
test("both sides make the same mark", () => {
  assert.equal(
    markWith("a".repeat(64))("synthetic-record"),
    "11c4245778e03bbcf7dfe5624625fd35100a942b6a2f2f31073c32e3ffcbb4b8"
  );
});

test("only the slot's own record is confirmed, and without its text", async () => {
  await check(({ pool, store, record, known }) =>
    Effect.gen(function* confirm() {
      const before = store.count.reads;
      assert.deepEqual(yield* pool.ask(account, known), {
        status: 204,
        body: "",
      });
      assert.equal(store.count.reads, before);
      assert.deepEqual(yield* pool.ask(account, pool.mark("another")), {
        status: 200,
        body: record,
      });
      assert.equal(store.count.reads, before + 1);
      for (const wrong of ["", "x", `${known}0`, known.toUpperCase()]) {
        assert.equal((yield* pool.ask(account, wrong)).status, 403);
      }
    })
  );
});

test("a mark opens nothing: journal, reader and storage worker are checked each time", async () => {
  await check(({ pool, store, known }) =>
    Effect.gen(function* refuse() {
      pool.blocked.add(account);
      assert.equal((yield* pool.ask(account, known)).status, 403);
      pool.blocked.clear();
      store.share(account, ["pools", "someone"]);
      assert.equal((yield* pool.ask(account, known)).status, 403);
      store.share(account, ["pools"]);
      const forged = { "x-pool-probe": "b".repeat(64) };
      assert.equal((yield* pool.ask(account, known, forged)).status, 403);
      assert.equal((yield* pool.ask(account, known)).status, 204);
    })
  );
});

test("a signed-out slot confirms no old record, and does not keep asking the store for it", async () => {
  await check(({ pool, store, known }) =>
    Effect.gen(function* signedOut() {
      pool.signedOut.add(account);
      const before = store.count.reads;
      for (let n = 0; n < 5; n += 1) {
        assert.equal((yield* pool.ask(account, known)).status, 403);
        assert.equal((yield* pool.ask(account)).status, 403);
      }
      assert.equal(store.count.reads, before);
      const marker = `pool-v1.empty.${"0".repeat(64)}`;
      store.rotate(account, marker, 1);
      assert.deepEqual(yield* pool.ask(account, known), {
        status: 200,
        body: marker,
      });
      assert.equal((yield* pool.ask(account, pool.mark(marker))).status, 204);
    })
  );
});

test("a change made through the secrets worker is seen at the next read", async () => {
  await check(({ pool, store, record, known }) =>
    Effect.gen(function* rotated() {
      const next = sealed();
      store.rotate(account, next, 1);
      assert.deepEqual(yield* pool.ask(account, known), {
        status: 200,
        body: next,
      });
      assert.equal(yield* pool.use(account), false);
      // The old text written back is still a change, read once more.
      store.rotate(account, record, 2);
      const before = store.count.reads;
      assert.equal((yield* pool.ask(account, known)).status, 204);
      assert.equal(store.count.reads, before + 1);
    })
  );
});

test("a record edited in the store itself is seen within the round", async () => {
  await check(({ pool, store, known }) =>
    Effect.gen(function* edited() {
      const next = sealed();
      store.editItem(account, next);
      yield* pass(45 * 60_000 - 1);
      assert.equal((yield* pool.ask(account, known)).status, 204);
      yield* pass(1);
      // The last read still counts for whoever asks first. The record is read
      // beside that answer, and the edit is seen as soon as it is.
      assert.equal((yield* pool.ask(account, known)).status, 204);
      yield* waitFor(
        "the edit to be seen",
        pool
          .ask(account, known)
          .pipe(
            Effect.map(({ status, body }) => status === 200 && body === next)
          )
      );
    })
  );
});

test("many readers of one due record share one read", async () => {
  await check(({ pool, store, known }) =>
    Effect.gen(function* together() {
      yield* pass(46 * 60_000);
      const before = store.count.reads;
      const replies = yield* Effect.all(
        Array.from({ length: 12 }, () => pool.ask(account, known)),
        { concurrency: 12 }
      );
      assert.ok(replies.every(({ status }) => status === 204));
      yield* waitFor("the due read", () => store.count.reads > before);
      assert.equal((yield* pool.ask(account, known)).status, 204);
      assert.equal(store.count.reads, before + 1);
    })
  );
});

test("a mark ages with the wall clock too, for a host that slept", async () => {
  await run(
    Effect.gen(function* slept() {
      const marks = recordMarks("a".repeat(64), "counted", 1);
      const clock = yield* TestClock.make();
      const value = sealed();
      marks.confirm("one", { value, kind: "record" }, "stamp", 0n, 0);
      const fresh = marks.fresh("one", "stamp").pipe(
        Effect.provideService(Clock.Clock, {
          ...clock,
          monotonicTimeNanos: Effect.succeed(0n),
        })
      );
      yield* clock.adjust(44 * 60_000);
      assert.ok(yield* fresh);
      yield* clock.adjust(2 * 60_000);
      assert.equal(yield* fresh, undefined);
    }).pipe(Effect.scoped)
  );
});

test("a read that ends after a later one changes nothing", async () => {
  await run(
    Effect.gen(function* overtaken() {
      const marks = recordMarks("a".repeat(64), "counted", 1);
      const [older, newer] = [sealed(), sealed()];
      const wall = yield* Clock.currentTimeMillis;
      marks.confirm("one", { value: newer, kind: "record" }, "new", 2n, wall);
      marks.confirm("one", { value: older, kind: "record" }, "new", 1n, wall);
      marks.drop("one", 1n);
      assert.equal(marks.names("one", marks.digest(newer)), true);
      // One that began later still counts, for the record and against it.
      marks.drop("one", 3n);
      assert.equal(marks.names("one", marks.digest(newer)), false);
      // What it found against the record outlasts a read from before it.
      marks.confirm("one", { value: older, kind: "record" }, "new", 2n, wall);
      assert.equal(marks.names("one", marks.digest(older)), false);
      marks.confirm("one", { value: newer, kind: "record" }, "new", 4n, wall);
      assert.equal(marks.names("one", marks.digest(newer)), true);
    })
  );
});

test("a signed-out slot is plainly refused, however old the mark of a record put back", async () => {
  await check(({ pool, store, known }) =>
    Effect.gen(function* putBack() {
      store.trouble("unreachable");
      yield* pass(61 * 60_000);
      assert.equal(yield* pool.unsure(account, known), true);
      pool.signedOut.add(account);
      assert.equal(yield* pool.unsure(account, known), false);
    })
  );
});

test("a replaced record is told within the five seconds of a read, though store and status hang", async () => {
  const store = countingStore([account]);
  await run(
    Effect.gen(function* hanging() {
      const marks = recordMarks("a".repeat(64), "counted", 1);
      const policy = {
        accounts: [account],
        consumer: "pools",
        expectedBackend: "counted",
        marks,
      } as const;
      const known = marks.digest(store.valueNow(account) ?? "");
      yield* readUnlessKnown(policy, account, false, known);
      store.rotate(account, sealed(), 1);
      store.slow(8000, 8000);
      const read = readUnlessKnown(policy, account, false, known).pipe(
        Effect.timeout(5000),
        Effect.flip
      );
      // The second waits behind the first.
      const reading = yield* Effect.forkChild(
        Effect.all([read, Effect.andThen(Effect.sleep(100), read)], {
          concurrency: 2,
        }),
        { startImmediately: true }
      );
      yield* pass(5100);
      for (const failure of yield* Fiber.join(reading)) {
        assert.ok(failure instanceof RecordUnread && failure.replaced);
      }
    }).pipe(
      Effect.provide(
        Layer.merge(
          testLayer({
            name: "pools",
            intercept: (asked) => store.answer(asked),
          }),
          TestClock.layer()
        )
      )
    )
  );
});

test("a signed-out slot is plainly refused while store and status hang", async () => {
  await check(({ pool, store, known }) =>
    Effect.gen(function* hanging() {
      yield* pass(61 * 60_000);
      pool.signedOut.add(account);
      // Without a mark of its own the writer has to ask.
      store.rotate(account, store.valueNow(account) ?? "", 1);
      store.slow(8000, 8000);
      const before = store.count.reads;
      const asking = yield* Effect.forkChild(pool.unsure(account, known), {
        startImmediately: true,
      });
      yield* waitFor("the read to start", () => store.count.reads > before);
      yield* pass(5000);
      assert.equal(yield* Fiber.join(asking), false);
    })
  );
});

test("a status slower than a read may wait is still learned, and then left alone", async () => {
  const names = accountsNamed(20);
  const store = countingStore(names);
  await run(
    Effect.gen(function* slowStatus() {
      const marks = recordMarks("a".repeat(64), "counted", names.length);
      const policy = {
        accounts: names,
        consumer: "pools",
        expectedBackend: "counted",
        marks,
      } as const;
      const all = Effect.forEach(
        names,
        (name) =>
          readUnlessKnown(
            policy,
            name,
            false,
            marks.digest(store.valueNow(name) ?? "")
          ).pipe(Effect.timeout(5000), Effect.isSuccess),
        { concurrency: 20 }
      );
      yield* all;
      yield* pass(61 * 60_000);
      store.trouble("unreachable");
      store.slow(0, 2100);
      for (let poll = 0; poll < 40; poll += 1) {
        const reading = yield* Effect.forkChild(all, {
          startImmediately: true,
        });
        yield* pass(5000);
        yield* Fiber.join(reading);
        yield* pass(55_000);
      }
      assert.ok(store.looks() <= 20, `${store.looks()} looks`);
    }).pipe(
      Effect.provide(
        Layer.merge(
          testLayer({
            name: "pools",
            intercept: (asked) => store.answer(asked),
          }),
          TestClock.layer()
        )
      )
    )
  );
});

test("a readiness check waits to hear of the limit, also for a replaced record", async () => {
  const store = countingStore([account]);
  await run(
    Effect.gen(function* both() {
      const marks = recordMarks("a".repeat(64), "counted", 1);
      const policy = {
        accounts: [account],
        consumer: "pools",
        expectedBackend: "counted",
        marks,
      } as const;
      const known = marks.digest(store.valueNow(account) ?? "");
      yield* readUnlessKnown(policy, account, false, known);
      store.rotate(account, sealed(), 1);
      store.trouble("limited");
      store.slow(0, 50);
      const reading = yield* Effect.forkChild(
        readUnlessKnown(policy, account, false, known, { probe: true }).pipe(
          Effect.flip,
          // Known by the time it fails, not only later.
          Effect.map((failure) => ({ failure, limited: marks.limited() }))
        ),
        { startImmediately: true }
      );
      yield* pass(100);
      const { failure, limited } = yield* Fiber.join(reading);
      assert.ok(failure instanceof RecordUnread);
      assert.equal(limited, true);
    }).pipe(
      Effect.provide(
        Layer.merge(
          testLayer({
            name: "pools",
            intercept: (asked) => store.answer(asked),
          }),
          TestClock.layer()
        )
      )
    )
  );
});

test("a read that proves nothing does not end a limit before the store's worker does", async () => {
  const store = countingStore([account]);
  await run(
    Effect.gen(function* answered() {
      const marks = recordMarks("a".repeat(64), "counted", 1);
      // One read finds the limit, and its worker then says so.
      store.trouble("limited");
      yield* store
        .answer({
          functionId: "secrets::resolve",
          payload: { ref: `secret://pool.${account}` },
        })
        .pipe(Effect.ignore);
      yield* marks.lookFor(0n, 1000);
      assert.equal(marks.limited(), true);
      assert.equal(yield* marks.away, true);
      yield* pass(2 * 60_000);
      store.trouble(undefined);
      marks.answered(yield* Clock.monotonicTimeNanos);
      assert.equal(yield* marks.away, true);
      yield* marks.lookFor(yield* Clock.monotonicTimeNanos, 1000);
      assert.equal(marks.limited(), false);
      assert.equal(yield* marks.away, false);
    }).pipe(
      Effect.provide(
        Layer.merge(
          testLayer({
            name: "pools",
            intercept: (asked) => store.answer(asked),
          }),
          TestClock.layer()
        )
      )
    )
  );
});
