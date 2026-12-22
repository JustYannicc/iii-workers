import assert from "node:assert/strict";
import { inspect } from "node:util";

import { Deferred, Effect, Exit, Fiber } from "effect";
import { SqlClient, SqlError } from "effect/sql";
import { TestClock } from "effect/testing";
import { privateSql } from "iii-effect-adapters/private-sql";
import { test } from "vitest";

import {
  consumeTools,
  issue,
  login,
  logout,
  manage,
  verify,
} from "../src/keys.ts";
import { store } from "../src/store.ts";
import { postgres, postgresWithLoss } from "./postgres.ts";
import {
  afterTransaction,
  policy,
  prepared,
  snapshot,
} from "./write-fixture.ts";

const run = async (
  work: Effect.Effect<void, unknown, SqlClient.SqlClient>,
  db = postgres
) => {
  await Effect.runPromise(work.pipe(Effect.provide(db), privateSql));
};

test("a lost successful COMMIT reports unknown and never repeats a rotation", async () => {
  let armed = false;
  let dropped = 0;
  const db = postgresWithLoss((response) => {
    if (armed && response.includes("COMMIT\0")) {
      armed = false;
      dropped += 1;
      return true;
    }
    return false;
  });
  await run(
    Effect.gen(function* rotate() {
      const { directory, session, sql } = yield* prepared;
      const old = yield* directory.transact((tx) =>
        issue(tx, session, "short", false, true)
      );
      armed = true;
      const lost = yield* Effect.flip(
        directory.transact((tx) => issue(tx, session, "short", true))
      );
      assert.equal(dropped, 1);
      assert.equal(lost.code, "outcome_unknown");
      assert.ok(!inspect(lost).includes("private driver detail"));
      assert.deepEqual(
        yield* sql`SELECT action FROM access_audit WHERE action='rotate.short'`,
        [{ action: "rotate.short" }]
      );
      const credentials = yield* directory.transact((tx) =>
        tx.state.credentials.filter((item) => item.kind === "short")
      );
      assert.equal(credentials.length, 1);
      assert.equal(
        (yield* Effect.flip(
          directory.transact((tx) => verify(tx, old.key, "verify"))
        )).status,
        401
      );
    }),
    db
  );
});

test("audit, enrollment and outbox refusals leave the directory and its history intact", async () => {
  await run(
    Effect.gen(function* atomic() {
      const { directory, session, admin, sql } = yield* prepared;
      const original = yield* directory.transact((tx) =>
        issue(tx, session, "short", false)
      );
      const tools = yield* directory.transact((tx) =>
        issue(tx, session, "tools", false)
      );
      const { credential } = yield* directory.transact((tx) =>
        verify(tx, original.key, "verify")
      );
      const before = yield* snapshot;
      yield* sql`ALTER TABLE access_audit ADD CONSTRAINT reject_audit CHECK (false) NOT VALID`;
      const denied = yield* Effect.all([
        Effect.flip(
          directory.transact((tx) => login(tx, "one", tx.state.revision))
        ),
        Effect.flip(
          directory.transact((tx) =>
            login(tx, "one", tx.state.revision, "admin")
          )
        ),
        Effect.flip(
          directory.transact((tx) => issue(tx, session, "static", false))
        ),
        Effect.flip(
          directory.transact((tx) => issue(tx, session, "short", true))
        ),
        Effect.flip(directory.transact((tx) => logout(tx, session))),
        Effect.flip(directory.transact((tx) => logout(tx, admin))),
      ]);
      yield* sql`ALTER TABLE access_audit DROP CONSTRAINT reject_audit`;
      yield* sql`ALTER TABLE events_admin_outbox ADD CONSTRAINT reject_event CHECK (false) NOT VALID`;
      const revoke = yield* Effect.flip(
        directory.transact((tx) => manage(tx, admin, credential))
      );
      yield* sql`ALTER TABLE access_enrollment ADD CONSTRAINT reject_count CHECK (false) NOT VALID`;
      const enrollment = yield* Effect.flip(
        directory.transact((tx) => {
          tx.state.revision += 1;
          tx.state.users = [];
        })
      );
      let passes = 0;
      const fenced = store(
        policy,
        Effect.suspend(() => {
          passes += 1;
          return passes === 2 ? Effect.fail("lease lost") : Effect.void;
        })
      );
      const claim = yield* Effect.flip(
        fenced.transact((tx) => consumeTools(tx, tools.key))
      );
      for (const failure of [...denied, revoke, enrollment, claim]) {
        assert.equal(failure.status, 503);
        assert.equal(failure.code, "unavailable");
      }
      assert.deepEqual(yield* snapshot, before);
      yield* directory.transact((tx) => consumeTools(tx, tools.key));
      assert.equal(
        (yield* Effect.flip(
          directory.transact((tx) => consumeTools(tx, tools.key))
        )).status,
        401
      );
    })
  );
});

test("only the current execution's acknowledged result can survive a lost return", async () => {
  await run(
    Effect.gen(function* acknowledged() {
      const { directory, session, sql } = yield* prepared;
      const client = afterTransaction(
        sql,
        Effect.die(new Error("private cleanup detail"))
      );
      const mint = directory
        .transact((tx) => issue(tx, session, "short", false))
        .pipe(Effect.provideService(SqlClient.SqlClient, client));
      const [first, second] = yield* Effect.all([mint, mint], {
        concurrency: 2,
      });
      assert.ok(first.key !== second.key);
      yield* directory.transact((tx) => verify(tx, first.key, "verify"));
      yield* directory.transact((tx) => verify(tx, second.key, "verify"));
      assert.deepEqual(
        yield* sql`SELECT action FROM access_audit WHERE action='issue.short'`,
        [{ action: "issue.short" }, { action: "issue.short" }]
      );
      const expired = yield* Effect.flip(
        directory
          .transact(() => ({ expiresAt: 1 }))
          .pipe(Effect.provideService(SqlClient.SqlClient, client))
      );
      assert.equal(expired.code, "outcome_unknown");
      yield* directory.transact((tx) => logout(tx, session));
      const denied = yield* Effect.flip(mint);
      assert.equal(denied.status, 401);
    })
  );
});

test.each(["before commit", "after commit", "timeout"] as const)(
  "cancellation or expiry %s never returns a grant",
  async (stage) => {
    await run(
      Effect.gen(function* cancel() {
        const { sql, session } = yield* prepared;
        const stopped = yield* Deferred.make<undefined>();
        const stall = Deferred.succeed(stopped, undefined).pipe(
          Effect.andThen(Effect.never)
        );
        let calls = 0;
        const directory = store(
          policy,
          Effect.suspend(() => {
            calls += 1;
            return calls === 2 && stage === "before commit"
              ? stall
              : Effect.void;
          })
        );
        const client =
          stage === "before commit" ? sql : afterTransaction(sql, stall);
        const fiber = yield* Effect.forkChild(
          directory
            .transact((tx) => issue(tx, session, "tools", false))
            .pipe(Effect.provideService(SqlClient.SqlClient, client))
        );
        yield* Deferred.await(stopped);
        if (stage === "timeout") {
          yield* TestClock.adjust("8 seconds");
          const failure = yield* Effect.flip(Fiber.join(fiber));
          assert.equal(failure.code, "outcome_unknown");
        } else {
          yield* Fiber.interrupt(fiber);
          assert.ok(Exit.hasInterrupts(yield* Fiber.await(fiber)));
        }
        assert.deepEqual(
          yield* sql`SELECT action FROM access_audit WHERE action='issue.tools'`,
          stage === "before commit" ? [] : [{ action: "issue.tools" }]
        );
      }).pipe(Effect.provide(TestClock.layer()))
    );
  }
);

test("an ambiguous driver error after an update and a mixed cleanup failure stay unknown", async () => {
  await run(
    Effect.gen(function* driver() {
      yield* prepared;
      const before = yield* snapshot;
      const failure = new SqlError.SqlError({
        reason: new SqlError.SerializationError({
          cause: new Error("private driver detail"),
          operation: "query",
        }),
      });
      for (const mixed of [false, true]) {
        let passes = 0;
        const directory = store(
          policy,
          Effect.suspend(() => {
            passes += 1;
            if (passes === 1) {
              return Effect.void;
            }
            const failed = Effect.fail(failure);
            return mixed
              ? failed.pipe(Effect.ensuring(Effect.die("cleanup")))
              : failed;
          })
        );
        const denied = yield* Effect.flip(
          directory.transact((tx) => login(tx, "one", tx.state.revision))
        );
        assert.equal(denied.code, "outcome_unknown");
        assert.ok(!inspect(denied).includes("private driver detail"));
      }
      assert.deepEqual(yield* snapshot, before);
    })
  );
});
