import assert from "node:assert/strict";
import { inspect } from "node:util";

import { Effect, Exit } from "effect";
import { SqlClient, SqlError } from "effect/sql";
import { privateSql } from "iii-effect-adapters/private-sql";
import { test } from "vitest";

import { logout } from "../src/keys.ts";
import { store } from "../src/store.ts";
import { postgres, postgresWithLoss } from "./postgres.ts";
import { policy, prepared, snapshot } from "./write-fixture.ts";

const rejectAtCommit = (code: string) =>
  Effect.gen(function* deferredTrigger() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.unsafe(`CREATE FUNCTION deny() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'private trigger detail' USING ERRCODE='${code}'; END $$`);
    yield* sql`CREATE CONSTRAINT TRIGGER deny AFTER INSERT ON access_audit
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION deny()`;
  });

test.each([
  ["40001", 503],
  ["23514", 503],
  ["P0001", 503],
  ["40003", 500],
  ["08006", 500],
] as const)(
  "COMMIT with SQLSTATE %s answers %i without retry",
  async (code, status) => {
    await Effect.runPromise(
      Effect.gen(function* rejected() {
        const { directory, session } = yield* prepared;
        const before = yield* snapshot;
        yield* rejectAtCommit(code);
        let attempts = 0;
        const failure = yield* Effect.flip(
          directory.transact((tx) => {
            attempts += 1;
            return logout(tx, session);
          })
        );
        assert.equal(failure.status, status);
        assert.equal(
          failure.code,
          status === 500 ? "outcome_unknown" : "unavailable"
        );
        assert.ok(!inspect(failure).includes("private trigger detail"));
        assert.equal(attempts, 1);
        assert.deepEqual(yield* snapshot, before);
      }).pipe(Effect.provide(postgres), privateSql)
    );
  }
);

test("a local error labelled serialization at handoff cannot prove rejection", async () => {
  await Effect.runPromise(
    Effect.gen(function* failBeforeCommit() {
      const { directory, sql, session } = yield* prepared;
      const before = yield* snapshot;
      const withTransaction: typeof sql.withTransaction = (body) =>
        sql.withTransaction(
          body.pipe(
            Effect.tap(() =>
              Effect.fail(
                new SqlError.SqlError({
                  reason: new SqlError.SerializationError({
                    cause: new Error("driver failure"),
                    operation: "query",
                  }),
                })
              )
            )
          )
        );
      const client = Object.assign(sql.bind(undefined), sql, {
        withTransaction,
      });
      const failure = yield* Effect.flip(
        directory
          .transact((tx) => logout(tx, session))
          .pipe(Effect.provideService(SqlClient.SqlClient, client))
      );
      assert.equal(failure.code, "outcome_unknown");
      assert.deepEqual(yield* snapshot, before);
    }).pipe(Effect.provide(postgres), privateSql)
  );
});

test("cancellation during rejected COMMIT cleanup cannot return a refusal", async () => {
  let armed = false;
  const cancel = new AbortController();
  const db = postgresWithLoss((response) => {
    if (armed && response.includes("ROLLBACK\0")) {
      armed = false;
      cancel.abort();
    }
    return false;
  });
  await Effect.runPromise(
    Effect.gen(function* cleanup() {
      const { directory, session } = yield* prepared;
      const before = yield* snapshot;
      yield* rejectAtCommit("23514");
      const run = Effect.runPromiseExitWith(
        yield* Effect.context<SqlClient.SqlClient>()
      );
      armed = true;
      const exit = yield* Effect.promise(
        async () =>
          await run(
            directory.transact((tx) => logout(tx, session)),
            { signal: cancel.signal }
          )
      );
      assert.ok(cancel.signal.aborted);
      assert.ok(Exit.hasInterrupts(exit));
      assert.deepEqual(yield* snapshot, before);
    }).pipe(Effect.provide(db), privateSql)
  );
});

test("a lost ROLLBACK response combined with an audit rejection stays unknown", async () => {
  let armed = false;
  const db = postgresWithLoss((response) => {
    if (armed && response.includes("ROLLBACK\0")) {
      armed = false;
      return true;
    }
    return false;
  });
  await Effect.runPromise(
    Effect.gen(function* mixed() {
      const { session, sql } = yield* prepared;
      const before = yield* snapshot;
      yield* sql`ALTER TABLE access_audit ADD CONSTRAINT reject_audit CHECK (false) NOT VALID`;
      armed = true;
      const failure = yield* Effect.flip(
        store(policy, Effect.void).transact((tx) => logout(tx, session))
      );
      assert.equal(armed, false);
      assert.equal(failure.code, "outcome_unknown");
      assert.deepEqual(yield* snapshot, before);
    }).pipe(Effect.provide(db), privateSql)
  );
});

test("a ROLLBACK command tag at COMMIT proves the transaction aborted", async () => {
  await Effect.runPromise(
    Effect.gen(function* aborted() {
      const { sql, session } = yield* prepared;
      const before = yield* snapshot;
      let checks = 0;
      const directory = store(
        policy,
        Effect.suspend(() => {
          checks += 1;
          // Leave the transaction aborted, so the backend answers COMMIT
          // with ROLLBACK rather than an ErrorResponse.
          return checks === 2 ? Effect.ignore(sql`SELECT 1 / 0`) : Effect.void;
        })
      );
      const failure = yield* Effect.flip(
        directory.transact((tx) => logout(tx, session))
      );
      assert.equal(checks, 2);
      assert.equal(failure.code, "unavailable");
      assert.deepEqual(yield* snapshot, before);
    }).pipe(Effect.provide(postgres), privateSql)
  );
});

test("cancellation while COMMIT is returning withholds the result even if the write landed", async () => {
  const cancel = new AbortController();
  let armed = false;
  const db = postgresWithLoss((response) => {
    if (armed && response.includes("COMMIT\0")) {
      armed = false;
      cancel.abort();
    }
    return false;
  });
  await Effect.runPromise(
    Effect.gen(function* cancelCommit() {
      const { directory, session, sql } = yield* prepared;
      const run = Effect.runPromiseExitWith(
        yield* Effect.context<SqlClient.SqlClient>()
      );
      armed = true;
      const exit = yield* Effect.promise(
        async () =>
          await run(
            directory.transact((tx) => logout(tx, session)),
            { signal: cancel.signal }
          )
      );
      assert.ok(cancel.signal.aborted);
      assert.ok(Exit.hasInterrupts(exit));
      assert.deepEqual(
        yield* sql`SELECT action FROM access_audit WHERE action='logout'`,
        [{ action: "logout" }]
      );
    }).pipe(Effect.provide(db), privateSql)
  );
});
