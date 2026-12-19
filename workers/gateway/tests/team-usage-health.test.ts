import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { onTestFinished, test } from "vitest";

import { publish, usageReporter } from "../src/team/health-file.ts";

const directory = async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "usage-health-"));
  onTestFinished(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
};

test("only a committed expiry interrupts the 30 second cadence and it stays reported", async () => {
  const dir = await directory();
  const file = path.join(dir, "usage.json");
  const db = databaseInMemory();
  onTestFinished(() => {
    db.main.close();
  });
  const live = Layer.merge(sqlLayer(), db.layer).pipe(
    Layer.provide(testLayer()),
    Layer.merge(TestClock.layer())
  );
  let expired: boolean | undefined;
  const report = usageReporter(
    Effect.sync(() => expired),
    file
  );
  const check = (at: number, checkedAt: number, expiredPending: boolean) =>
    Effect.gen(function* checkReading() {
      yield* TestClock.setTime(at);
      yield* report;
      const contents = yield* Effect.promise(
        async () => await readFile(file, "utf-8")
      );
      assert.equal(contents, JSON.stringify({ checkedAt, expiredPending }));
    });
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      const sql = yield* SqlClient.SqlClient;
      yield* TestClock.setTime(1);
      yield* report;
      assert.deepEqual(
        yield* Effect.promise(async () => await readdir(dir)),
        []
      );
      expired = false;
      yield* check(100, 100, false);
      yield* check(30_099, 100, false);
      yield* check(30_100, 30_100, false);
      // An attempted deletion is uncertain until the transaction commits.
      const expire = Effect.gen(function* expirePending() {
        expired = undefined;
        yield* sql.afterCommit(
          Effect.sync(() => {
            expired = true;
          })
        );
      });
      yield* Effect.flip(
        sql.withTransaction(Effect.andThen(expire, Effect.fail("rollback")))
      );
      yield* check(60_100, 30_100, false);
      expired = false;
      yield* check(60_101, 60_101, false);
      yield* sql.withTransaction(expire);
      yield* check(60_102, 60_102, true);
      expired = undefined;
      yield* check(90_102, 60_102, true);
      expired = false;
      yield* check(90_103, 90_103, true);
    }).pipe(Effect.provide(live))
  );
  assert.equal(db.open.size, 0);
  const metadata = await stat(file);
  assert.equal(metadata.mode % 512, 0o600);
  assert.deepEqual(await readdir(dir), ["usage.json"]);
});

test("a failed publication leaves no temporary file and retries the first loss", async () => {
  const dir = await directory();
  const file = path.join(dir, "usage.json");
  let expired = false;
  const report = usageReporter(
    Effect.sync(() => expired),
    file
  );
  await Effect.runPromise(
    Effect.gen(function* retry() {
      yield* TestClock.setTime(100);
      yield* report;
      expired = true;
      yield* Effect.promise(async () => {
        await rm(file);
        await mkdir(file);
      });
      yield* report;
      assert.deepEqual(yield* Effect.promise(async () => await readdir(dir)), [
        "usage.json",
      ]);
      yield* Effect.promise(async () => {
        await rm(file, { recursive: true });
      });
      expired = false;
      yield* TestClock.setTime(101);
      yield* report;
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(
    await readFile(file, "utf-8"),
    JSON.stringify({ checkedAt: 101, expiredPending: true })
  );
});

test("publication selects only the timestamp and the intended flag", async () => {
  const dir = await directory();
  const file = path.join(dir, "audit.json");
  const reading = { checkedAt: 100, healthy: true, detail: "omit" };
  assert.equal(await Effect.runPromise(publish(undefined, reading)), false);
  assert.equal(await Effect.runPromise(publish(file, reading)), true);
  const invalid = [
    { ...reading, checkedAt: 0 },
    { ...reading, expiredPending: true },
  ];
  const attempts = await Effect.runPromise(
    Effect.all(invalid.map((value) => publish(file, value)))
  );
  assert.deepEqual(attempts, [false, false]);
  assert.equal(
    await readFile(file, "utf-8"),
    JSON.stringify({ checkedAt: 100, healthy: true })
  );
});
