// Run from live-usage.ts on its disposable PostgreSQL instance.
// Two writers of one pool: the look without a lock never calls both of them
// ready, and it does not wait for what holds up the check with a lock.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Deferred, Effect, Fiber, Result } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import {
  acquire,
  check,
  release,
  renew,
  takeOver,
} from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { lookAtLease } from "iii-effect-adapters/lease-look";

const ttl = 30_000;
const rounds = 100;
// Far more than a look needs, and far less than what it must not wait for.
const holds = (token: Generation) =>
  Effect.isSuccess(lookAtLease(token)).pipe(
    Effect.timeout("15 seconds"),
    Effect.orDie
  );
const refusal = (token: Generation) =>
  Effect.map(Effect.flip(lookAtLease(token)), (failure) => failure._tag);

const expire = (token: Generation) =>
  Effect.gen(function* expireNow() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE pool_leases SET expires_at = clock_timestamp() WHERE pool = ${token.pool}`;
  });

// Another session does `work` and keeps its transaction open for `meanwhile`.
const uncommitted = <A, E, B, F>(
  work: Effect.Effect<A, E, SqlClient.SqlClient>,
  end: "commit" | "rollback" | "disconnect",
  meanwhile: (done: A) => Effect.Effect<B, F, SqlClient.SqlClient>
) =>
  Effect.gen(function* holdOpen() {
    const sql = yield* SqlClient.SqlClient;
    const done = yield* Deferred.make<{ value: A; pid: number }>();
    const go = yield* Deferred.make<undefined>();
    const other = yield* Effect.forkChild(
      Effect.result(
        sql.withTransaction(
          Effect.gen(function* change() {
            const value = yield* work;
            const [row] = yield* sql<{
              pid: number;
            }>`SELECT pg_backend_pid() AS pid`;
            assert.ok(row);
            yield* Deferred.succeed(done, { value, pid: row.pid });
            yield* Deferred.await(go);
            if (end === "rollback") {
              return yield* Effect.fail("rolled back");
            }
          })
        )
      )
    );
    const { value, pid } = yield* Deferred.await(done);
    // A failed assertion must end the other session too, not wait for it.
    yield* meanwhile(value).pipe(
      Effect.andThen(
        end === "disconnect"
          ? sql`SELECT pg_terminate_backend(${pid})`
          : Effect.void
      ),
      Effect.ensuring(Deferred.succeed(go, undefined))
    );
    const ended = yield* Fiber.join(other);
    assert.equal(Result.isSuccess(ended), end === "commit");
    return value;
  });

const proveTakeovers = Effect.gen(function* proveTakeovers() {
  const pool = randomUUID();
  let held = yield* acquire(pool, randomUUID(), ttl);
  assert.ok(yield* holds(held));
  assert.equal(yield* refusal({ ...held, owner: randomUUID() }), "LeaseLost");
  assert.equal(
    yield* refusal({ ...held, generation: held.generation + 1 }),
    "LeaseLost"
  );

  // A takeover nobody has committed: the old writer is out already, because
  // only an expired lease can be taken, and the new one is not in yet.
  for (const end of ["rollback", "disconnect", "commit"] as const) {
    const previous = held;
    yield* expire(previous);
    const next = yield* uncommitted(
      takeOver(previous, randomUUID(), ttl),
      end,
      (successor) =>
        Effect.gen(function* neither() {
          assert.equal(yield* refusal(previous), "LeaseLost");
          assert.equal(yield* refusal(successor), "LeaseLost");
        })
    );
    assert.equal(yield* refusal(previous), "LeaseLost");
    assert.equal(yield* holds(next), end === "commit");
    if (end === "commit") {
      held = next;
    }
  }

  // An uncommitted release still counts as held. Nobody can take the lease
  // before it is committed, so there is still only one writer.
  const leaving = held;
  const successor = randomUUID();
  yield* uncommitted(release(leaving), "commit", () =>
    Effect.gen(function* stillOne() {
      const sql = yield* SqlClient.SqlClient;
      assert.ok(yield* holds(leaving));
      const taken = yield* Effect.result(
        sql.withTransaction(
          Effect.andThen(
            sql`SET LOCAL lock_timeout = '200ms'`,
            takeOver(leaving, successor, ttl)
          )
        )
      );
      assert.ok(Result.isFailure(taken));
    })
  );
  assert.equal(yield* refusal(leaving), "LeaseLost");
  const last = yield* takeOver(leaving, successor, ttl);
  assert.ok(yield* holds(last));
  assert.equal(yield* refusal(leaving), "LeaseLost");
});

// Writers take the lease from each other as fast as they can. Every look is
// ordered against the takeovers by the time it started.
const proveOrder = Effect.gen(function* proveOrder() {
  const pool = randomUUID();
  let newest = yield* acquire(pool, randomUUID(), ttl);
  const known: Generation[] = [newest];
  let looks = 0;
  const watch = Effect.gen(function* watch() {
    while (known.length <= rounds) {
      const seen = newest;
      const older = known.filter((one) => one.generation < seen.generation);
      for (const one of older.slice(-2)) {
        assert.equal(yield* refusal(one), "LeaseLost");
        looks += 1;
      }
      yield* Effect.yieldNow;
    }
  });
  const watchers = yield* Effect.forkChild(
    Effect.all([watch, watch, watch], { concurrency: "unbounded" })
  );
  for (let round = 0; round < rounds; round += 1) {
    const previous = newest;
    yield* expire(previous);
    const next = yield* takeOver(previous, randomUUID(), ttl);
    assert.ok(yield* holds(next));
    newest = next;
    known.push(next);
  }
  yield* Fiber.join(watchers);
  assert.ok(looks > 100);
});

// The supervisor's own command, as it starts it for every look.
const command = (token: Generation) =>
  Effect.tryPromise(async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "lease-look-"));
    try {
      const owner = path.join(folder, "owner");
      const address = path.join(folder, "address");
      const { OUTBOX_TEST_PASSWORD, OUTBOX_TEST_PORT, PATH } = process.env;
      await writeFile(owner, token.owner, { mode: 0o600 });
      await writeFile(
        address,
        `postgresql://postgres:${OUTBOX_TEST_PASSWORD}@127.0.0.1:${OUTBOX_TEST_PORT}/postgres`,
        { mode: 0o600 }
      );
      const { status, stdout } = spawnSync(
        process.execPath,
        [path.join(import.meta.dirname, "../../pools/src/setup/generation.ts")],
        {
          encoding: "utf-8",
          env: {
            PATH,
            POOL_NAME: token.pool,
            POOL_OWNER_FILE: owner,
            POOL_DATABASE_URL_FILE: address,
          },
          timeout: 30_000,
        }
      );
      return { code: status, output: stdout };
    } finally {
      await rm(folder, { recursive: true });
    }
  });

const settings = (change: "hold" | "free") =>
  Effect.gen(function* changeSettings() {
    const sql = yield* SqlClient.SqlClient;
    // Commits wait for a copy that does not exist, as they would for a disk.
    yield* change === "hold"
      ? sql`ALTER SYSTEM SET synchronous_standby_names = 'nobody'`
      : sql`ALTER SYSTEM RESET synchronous_standby_names`;
    yield* sql`SELECT pg_reload_conf()`;
    yield* waitFor(
      "the setting in this session",
      sql<{
        held: boolean;
      }>`SELECT current_setting('synchronous_standby_names') <> '' AS held`.pipe(
        Effect.map(([row]) => row?.held === (change === "hold")),
        Effect.orDie
      ),
      { within: 30_000 }
    );
  });

const waitingForCommit = (count: number) =>
  Effect.gen(function* waiting() {
    const sql = yield* SqlClient.SqlClient;
    yield* waitFor(
      "sessions waiting for their commit",
      sql`SELECT 1 FROM pg_stat_activity WHERE wait_event = 'SyncRep'`.pipe(
        Effect.map((rows) => rows.length >= count),
        Effect.orDie
      ),
      { within: 30_000 }
    );
  });

const proveStall = Effect.gen(function* proveStall() {
  const sql = yield* SqlClient.SqlClient;
  const token = yield* acquire(randomUUID(), randomUUID(), ttl);
  yield* Effect.acquireUseRelease(
    settings("hold"),
    () =>
      Effect.gen(function* whileCommitsHang() {
        // The first of these may still get through before the setting acts.
        const locked = yield* Effect.forkChild(Effect.forever(check(token)));
        yield* waitingForCommit(1);
        // The renewal of the same lease hangs too and keeps the row locked.
        const renewal = yield* Effect.forkChild(renew(token, ttl));
        for (let look = 0; look < 20; look += 1) {
          assert.ok(yield* holds(token));
        }
        assert.deepEqual(yield* command(token), {
          code: 0,
          output: `${token.generation}\n`,
        });
        assert.equal(renewal.pollUnsafe(), undefined);
        yield* settings("free");
        yield* Fiber.interrupt(locked);
        yield* Fiber.join(renewal);
      }),
    () => Effect.orDie(settings("free"))
  );
  assert.ok(yield* holds(token));

  // A server that takes no writes is named before the lease is judged, since a
  // live lease can look expired on a copy that lags.
  for (const change of [Effect.void, expire(token)]) {
    yield* change;
    const readOnly = yield* Effect.flip(
      sql.withTransaction(
        Effect.andThen(sql`SET TRANSACTION READ ONLY`, lookAtLease(token))
      )
    );
    assert.equal("_tag" in readOnly && readOnly._tag, "DatabaseReadOnly");
  }
  assert.equal((yield* command(token)).code, 3);
});

// A renewal that hangs until its lease has run out: the look says so, nobody
// can take the lease meanwhile, and it holds again once the commit is through.
const proveLateRenewal = Effect.gen(function* proveLateRenewal() {
  const sql = yield* SqlClient.SqlClient;
  const token = yield* Effect.acquireUseRelease(
    settings("hold"),
    () =>
      Effect.gen(function* whileItHangs() {
        // Taken while commits hang already, by one that does not wait. Switching
        // that on can take longer on a busy machine than this lease lasts.
        const short = yield* sql.withTransaction(
          Effect.andThen(
            sql`SET LOCAL synchronous_commit = local`,
            acquire(randomUUID(), randomUUID(), 3000)
          )
        );
        const renewal = yield* Effect.forkChild(renew(short, ttl));
        yield* waitingForCommit(1);
        yield* waitFor(
          "the lease to run out",
          holds(short).pipe(
            Effect.map((held) => !held),
            Effect.provideService(SqlClient.SqlClient, sql)
          ),
          { within: 30_000 }
        );
        const taken = yield* Effect.result(
          sql.withTransaction(
            Effect.andThen(
              sql`SET LOCAL lock_timeout = '200ms'`,
              takeOver(short, randomUUID(), ttl)
            )
          )
        );
        assert.ok(Result.isFailure(taken));
        yield* settings("free");
        yield* Fiber.join(renewal);
        return short;
      }),
    () => Effect.orDie(settings("free"))
  );
  assert.ok(yield* holds(token));
  const refused = yield* Effect.flip(takeOver(token, randomUUID(), ttl));
  assert.equal(refused._tag, "LeaseLost");
  yield* release(token);
});

export const proveLeaseLook = Effect.gen(function* proveLeaseLook() {
  yield* proveTakeovers;
  yield* proveOrder;
  yield* proveStall;
  yield* proveLateRenewal;
});
