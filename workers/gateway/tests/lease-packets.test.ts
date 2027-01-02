// A transaction whose first lease check travels with its first reads, and whose
// last one travels behind its last writes. Each case breaks one of them.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { inspect } from "node:util";

import { Deferred, Effect, Exit, Fiber, Schema } from "effect";
import { SqlClient, SqlError } from "effect/sql";
import { waitFor } from "iii-effect";
import {
  acquire,
  check,
  createLeaseTable,
  fenced,
  fencedWith,
  LeaseLost,
  leaseTransaction,
  withConfirmation,
  within,
} from "iii-effect-adapters/generation";
import type { AtEnd, Generation } from "iii-effect-adapters/generation";
import { lastWrite } from "iii-effect-adapters/last-write";
import {
  named,
  nothing,
  question,
  statement,
} from "iii-effect-adapters/questions";
import { test } from "vitest";

import { onRouteRetry, transactionWith } from "../src/routing/transaction.ts";
import type { Hook } from "../src/routing/types.ts";
import { openOutbox } from "../src/team/outbox.ts";
import { packetReader } from "./postgres-packets.ts";
import { start } from "./team-pause-fixture.ts";
import { postgresWithFaults } from "./team-postgres.ts";

const isLeaseCheck = (text: string) => text.includes("FROM pool_leases");
const run = async <E>(
  program: (
    trips: (readonly string[])[]
  ) => Effect.Effect<void, E, SqlClient.SqlClient>
) => {
  const trips: (readonly string[])[] = [];
  const read = packetReader();
  await Effect.runPromise(
    program(trips).pipe(
      Effect.provide(
        postgresWithFaults({
          onPacket: (packet) => {
            trips.push(read(packet));
          },
        })
      )
    )
  );
};

const setup = Effect.gen(function* prepare() {
  const sql = yield* SqlClient.SqlClient;
  yield* createLeaseTable;
  yield* sql`CREATE TABLE written (value text)`;
  return { sql, token: yield* acquire("example", randomUUID(), 60_000) };
});
const expire = SqlClient.SqlClient.use(
  (sql) =>
    sql`UPDATE pool_leases SET expires_at=clock_timestamp() - interval '1 second'`
);
/** Until the lease has run out by the clock, which no rollback turns back. */
const outlive = SqlClient.SqlClient.use(
  (sql) => sql`SELECT pg_sleep(extract(epoch FROM
    expires_at - clock_timestamp()) + 0.01) FROM pool_leases`
);
const values = SqlClient.SqlClient.use((sql) =>
  sql<{ value: string }>`SELECT value FROM written ORDER BY value`.pipe(
    Effect.map((rows) => rows.map(({ value }) => value))
  )
);
const write = (value: string) =>
  SqlClient.SqlClient.use((sql) => sql`INSERT INTO written VALUES (${value})`);
const one = statement((sql) => sql`SELECT 1 AS one`);
const ticket = () => ({
  id: randomUUID(),
  provider: "lab",
  model: "tiny",
  peakStreams: 1,
});
const noWork = () => Effect.succeed({ value: undefined });
/** As routing opens its own: what joins it has no check and no savepoint. */
const joined = <A, E, R>(token: Generation, work: Effect.Effect<A, E, R>) =>
  leaseTransaction(
    token,
    nothing,
    () => work.pipe(Effect.map((value) => ({ value }))),
    { sequential: true }
  );
const isLost = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) &&
  exit.cause.reasons.some(
    (reason) => reason._tag === "Fail" && reason.error instanceof LeaseLost
  );

/** A token whose proof the test holds in its hands. */
const confirmed = (token: Generation) => {
  const seen = { fresh: true, faults: 0, waits: 0, onWait: () => {} };
  return {
    seen,
    guarded: withConfirmation(token, {
      fresh: () => seen.fresh,
      wait: Effect.sync(() => {
        seen.waits += 1;
        seen.onWait();
        return seen.fresh;
      }),
      fault: Effect.sync(() => {
        seen.faults += 1;
      }),
    }),
  };
};

test("a writer without the lease runs nothing behind its first packet, and says so", async () => {
  await run(() =>
    Effect.gen(function* lost() {
      const { token } = yield* setup;
      const { guarded, seen } = confirmed(token);
      yield* expire;
      let bodies = 0;
      const exit = yield* Effect.exit(
        fencedWith(guarded, one, () =>
          Effect.sync(() => {
            bodies += 1;
            return { value: undefined };
          })
        )
      );
      assert.ok(isLost(exit));
      assert.equal(bodies, 0);
      assert.equal(seen.faults, 1);
      assert.deepEqual(yield* values, []);
    })
  );
});

test("a lost lease is told even if a statement beside its check fails", async () => {
  await run(() =>
    Effect.gen(function* tellAnyway() {
      const { token } = yield* setup;
      const { guarded, seen } = confirmed(token);
      const broken = statement((sql) => sql`SELECT 1 / (SELECT 0)`);
      assert.ok(
        Exit.isFailure(yield* Effect.exit(fencedWith(guarded, broken, noWork)))
      );
      assert.equal(seen.faults, 0);
      yield* expire;
      assert.ok(
        Exit.isFailure(yield* Effect.exit(fencedWith(guarded, broken, noWork)))
      );
      assert.equal(seen.faults, 1);
    })
  );
});

test("a lost lease is told once if the last packet fails beside its check", async () => {
  await run(() =>
    Effect.gen(function* tellAtTheEnd() {
      const { sql, token } = yield* setup;
      const { guarded, seen } = confirmed(token);
      yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp() + interval '1 second'`;
      const exit = yield* Effect.exit(
        fencedWith(guarded, one, () =>
          Effect.gen(function* outliveLease() {
            yield* sql`INSERT INTO written VALUES ('before')`;
            // By the clock, which the rollback cannot turn back.
            yield* outlive;
            return {
              value: undefined,
              last: [lastWrite(() => sql`SELECT 1 / (SELECT 0)`)],
            };
          })
        )
      );
      assert.ok(Exit.isFailure(exit) && !isLost(exit));
      assert.equal(seen.faults, 1);
      assert.deepEqual(yield* values, []);
    })
  );
});

test("work that fails without a savepoint is never saved, even if somebody catches it", async () => {
  await run(() =>
    Effect.gen(function* caught() {
      const { token } = yield* setup;
      const half = Effect.andThen(write("half"), Effect.fail("no more"));
      const exit = yield* Effect.exit(
        joined(token, Effect.ignore(within(token, () => half)))
      );
      assert.ok(Exit.isFailure(exit));
      assert.deepEqual(yield* values, []);
      // In a transaction of its own it has a savepoint, which takes the half back.
      const { withTransaction } = yield* SqlClient.SqlClient;
      yield* withTransaction(
        Effect.andThen(Effect.ignore(within(token, () => half)), write("other"))
      );
      assert.deepEqual(yield* values, ["other"]);
    })
  );
});

test("a remembered place that is gone costs one transaction, and the next finds the new one", async () => {
  await run(() =>
    Effect.gen(function* moved() {
      const { sql, token } = yield* setup;
      yield* sql`CREATE SCHEMA first`;
      yield* sql`CREATE TABLE first.place AS SELECT 'here' AS value`;
      const look = named(
        question(
          (client) => client`SELECT quote_ident(nspname) AS name
            FROM pg_namespace WHERE nspname IN ('first', 'second')`,
          Schema.Struct({ name: Schema.String }),
          ([row]) => Effect.succeed(row?.name ?? "")
        ),
        (schema) =>
          question(
            (client) =>
              client`SELECT value FROM ${client.literal(schema)}.place`,
            Schema.Struct({ value: Schema.String }),
            ([row]) => Effect.succeed(row?.value)
          )
      );
      const ask = fencedWith(token, look, (answer) =>
        answer.pipe(Effect.map((value) => ({ value })))
      );
      assert.equal(yield* ask, "here");
      assert.equal(yield* ask, "here");
      yield* sql`ALTER SCHEMA first RENAME TO second`;
      assert.ok(Exit.isFailure(yield* Effect.exit(ask)));
      assert.equal(yield* ask, "here");
    })
  );
});

test("a second choice saves the first delivery and then its own, together", async () => {
  await run((trips) =>
    Effect.gen(function* secondChoice() {
      const { sql, token } = yield* setup;
      const outbox = yield* openOutbox(token);
      const book = (work: Hook) =>
        transactionWith(
          { ...token, check: check(token), lease: token },
          nothing,
          () => work.pipe(Effect.map((value) => ({ value })))
        );
      const [first, second] = [ticket(), ticket()];
      yield* book(outbox.begin(first, "blue", "caller", 0));
      yield* book(
        outbox.finish(first.id, "throttled", undefined, "reselecting")
      );
      const from = trips.length;
      yield* book(
        Effect.andThen(
          outbox.finish(first.id, "throttled", undefined, "retried"),
          outbox.begin(second, "blue", "caller", 0)
        )
      );
      const last = trips
        .slice(from)
        .find((trip) =>
          trip.some((text) => text.includes("UPDATE gateway_outbox"))
        );
      const at = (words: string) =>
        last?.findIndex((text) => text.includes(words)) ?? -1;
      assert.ok(at("UPDATE gateway_outbox") >= 0);
      assert.ok(at("UPDATE gateway_outbox") < at("INSERT INTO gateway_outbox"));
      assert.ok(at("INSERT INTO gateway_outbox") < at("FROM pool_leases"));
      const rows = yield* sql<{
        delivery: string;
        ready: boolean;
      }>`SELECT delivery, ready FROM gateway_outbox`;
      assert.deepEqual(
        new Map(rows.map(({ delivery, ready }) => [delivery, ready])),
        new Map([
          [first.id, true],
          [second.id, false],
        ])
      );
    })
  );
});

test("a refused last write never quotes its values", async () => {
  await run(() =>
    Effect.gen(function* quoteNothing() {
      const { token } = yield* setup;
      const outbox = yield* openOutbox(token);
      const twice = ticket();
      const book = joined(token, outbox.begin(twice, "blue", "caller", 0));
      yield* book;
      const exit = yield* Effect.exit(book);
      assert.ok(Exit.isFailure(exit));
      const said = inspect(exit.cause, { depth: null, showHidden: true });
      assert.ok(
        !said.includes(twice.id),
        "PostgreSQL names the key it refused"
      );
    })
  );
});

test("work beside another fiber's savepoint keeps a savepoint of its own", async () => {
  await run(() =>
    Effect.gen(function* sideBySide() {
      const { sql, token } = yield* setup;
      const opened = yield* Deferred.make<undefined>();
      const rolledBack = sql.withTransaction(
        Deferred.succeed(opened, undefined).pipe(
          Effect.andThen(write("gone")),
          Effect.andThen(Effect.yieldNow),
          Effect.andThen(Effect.fail("rolled back"))
        )
      );
      yield* fenced(
        token,
        Effect.all(
          [
            Effect.ignore(rolledBack),
            Effect.andThen(
              Deferred.await(opened),
              within(token, () => write("kept"))
            ),
          ],
          { concurrency: 2 }
        )
      );
      assert.deepEqual(yield* values, ["kept"]);
    })
  );
});

test("nobody can catch the refusal of a write handed over for the end", async () => {
  await run(() =>
    Effect.gen(function* catchEarly() {
      const { sql, token } = yield* setup;
      const refused = lastWrite(
        () => sql`INSERT INTO written VALUES ('refused') RETURNING value`,
        Schema.Unknown,
        () => "refused"
      );
      // The answer has another form than it has to, and nobody looks further.
      const odd = lastWrite(
        () => sql`INSERT INTO written VALUES ('odd') RETURNING value`,
        Schema.Struct({ value: Schema.Finite })
      );
      for (const last of [refused, odd]) {
        const work = within(token, (atEnd: AtEnd<string>) =>
          Effect.ignore(atEnd(last))
        );
        for (const use of [
          work,
          joined(token, work),
          sql.withTransaction(work),
        ]) {
          assert.ok(Exit.isFailure(yield* Effect.exit(use)));
        }
      }
      assert.deepEqual(yield* values, []);
    })
  );
});

test("a write handed over in a savepoint that goes back is never saved", async () => {
  await run(() =>
    Effect.gen(function* goneWithSavepoint() {
      const { sql, token } = yield* setup;
      const inSavepoint = (ending: Effect.Effect<void, string>) =>
        within(token, (atEnd: AtEnd<never>) =>
          Effect.andThen(
            write("beside"),
            Effect.ignore(
              sql.withTransaction(
                Effect.andThen(
                  atEnd(
                    lastWrite(() => sql`INSERT INTO written VALUES ('gone')`)
                  ),
                  ending
                )
              )
            )
          )
        );
      // Whether the savepoint goes back or not: it is no place for such a write.
      for (const ending of [Effect.fail("caught"), Effect.void]) {
        const work = inSavepoint(ending);
        for (const use of [work, joined(token, work)]) {
          assert.ok(Exit.isFailure(yield* Effect.exit(use)));
        }
      }
      assert.deepEqual(yield* values, []);
    })
  );
});

test("a write kept for after its transaction is refused", async () => {
  await run(() =>
    Effect.gen(function* keepForLater() {
      const { sql, token } = yield* setup;
      const later = lastWrite(() => sql`INSERT INTO written VALUES ('later')`);
      const joining = yield* joined(
        token,
        within(token, (atEnd) => Effect.succeed(atEnd))
      );
      const fencing = yield* within(token, (atEnd) => Effect.succeed(atEnd));
      // Neither alone nor in somebody else's transaction.
      for (const atEnd of [joining, fencing]) {
        for (const use of [atEnd(later), sql.withTransaction(atEnd(later))]) {
          assert.ok(Exit.isFailure(yield* Effect.exit(use)));
        }
      }
      assert.deepEqual(yield* values, []);
    })
  );
});

test("a delivery is settled once, also twice in one transaction", async () => {
  await run(() =>
    Effect.gen(function* settleTwice() {
      const { sql, token } = yield* setup;
      const outbox = yield* openOutbox(token);
      const booked = ticket();
      yield* joined(token, outbox.begin(booked, "blue", "caller", 0));
      const exit = yield* Effect.exit(
        joined(
          token,
          Effect.andThen(
            outbox.finish(booked.id, "ok"),
            outbox.finish(booked.id, "failed")
          )
        )
      );
      assert.ok(Exit.isFailure(exit));
      assert.deepEqual(yield* sql`SELECT ready FROM gateway_outbox`, [
        { ready: false },
      ]);
      yield* joined(token, outbox.finish(booked.id, "ok"));
      assert.deepEqual(
        yield* sql`SELECT ready, turn->>'status' AS status FROM gateway_outbox`,
        [{ ready: true, status: "ok" }]
      );
    })
  );
});

test("somebody who leaves in the middle only wakes the heartbeat, and it tells a lost lease", async () => {
  await run((trips) =>
    Effect.gen(function* leaveEarly() {
      const sql = yield* SqlClient.SqlClient;
      const { faults, runtime } = yield* start();
      const { token } = runtime;
      const leave = (
        work: Effect.Effect<unknown, unknown, SqlClient.SqlClient>
      ) =>
        Effect.gen(function* interruptInside() {
          const inside = yield* Deferred.make<undefined>();
          const fiber = yield* Effect.forkChild(
            fencedWith(token, one, () =>
              work.pipe(
                Effect.andThen(Deferred.succeed(inside, undefined)),
                Effect.andThen(Effect.never)
              )
            )
          );
          yield* Deferred.await(inside);
          const from = trips.length;
          yield* Fiber.interrupt(fiber);
          return from;
        });
      // With the lease still there it is renewed, and nobody hears of anything.
      const from = yield* leave(Effect.void);
      yield* waitFor("the renewal", () =>
        trips
          .slice(from)
          .flat()
          .some((text) => text.includes("UPDATE pool_leases"))
      );
      assert.deepEqual(faults, []);
      assert.equal(runtime.fresh(), true);
      yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp() + interval '1 second'`;
      yield* leave(outlive);
      yield* runtime.stopped;
      assert.deepEqual(faults, ["lease_lost"]);
    }).pipe(Effect.scoped)
  );
});

test("a conflict is told as one, and a lost lease beside it all the same", async () => {
  await run(() =>
    Effect.gen(function* bothAtOnce() {
      const { sql, token } = yield* setup;
      const { guarded, seen } = confirmed(token);
      const failure = yield* Effect.flip(
        fencedWith(guarded, one, () =>
          Effect.as(expire, {
            value: undefined,
            last: [
              lastWrite(
                () => sql`UPDATE written SET value='x' RETURNING value`,
                Schema.Unknown,
                () => "conflict"
              ),
            ],
          })
        )
      );
      assert.equal(failure, "conflict");
      assert.equal(seen.faults, 1);
    })
  );
});

test("a late answer asks nothing more, and the next try can still wait out an outage", async () => {
  await run((trips) =>
    Effect.gen(function* lateThenAway() {
      const { sql, token } = yield* setup;
      const { guarded, seen } = confirmed(token);
      let begins = 0;
      const away = new SqlError.SqlError({
        reason: new SqlError.ConnectionError({
          cause: "away",
          operation: "acquireConnection",
        }),
      });
      // The second BEGIN finds no database, the third one does.
      const withTransaction: typeof sql.withTransaction = (body) =>
        Effect.suspend(() => {
          begins += 1;
          return begins === 2 ? Effect.fail(away) : sql.withTransaction(body);
        });
      const client = Object.assign(sql.bind(undefined), sql, {
        withTransaction,
      });
      seen.onWait = () => {
        seen.fresh = true;
      };
      const pausing = statement((asked) => {
        seen.fresh = begins !== 1;
        return asked`SELECT 1 AS one`;
      });
      const from = trips.length;
      yield* transactionWith(
        { ...token, check: check(guarded), lease: guarded },
        pausing,
        () => Effect.as(write("once"), { value: undefined }),
        undefined,
        { open: () => true }
      ).pipe(Effect.provideService(SqlClient.SqlClient, client));
      assert.equal(begins, 3);
      assert.equal(seen.faults, 0);
      const sent = trips.slice(from);
      const ended = sent.findIndex((trip) => trip[0] === "ROLLBACK");
      assert.ok(
        sent[ended - 1]?.some(isLeaseCheck) === true,
        "nothing was asked between the late answer and the rollback"
      );
      assert.deepEqual(yield* values, ["once"]);
    })
  );
});

test("a lost lease asks nothing more before its rollback", async () => {
  await run((trips) =>
    Effect.gen(function* lostAndPatient() {
      const { token } = yield* setup;
      const { guarded, seen } = confirmed(token);
      yield* expire;
      const from = trips.length;
      const exit = yield* Effect.exit(
        transactionWith(
          { ...token, check: check(guarded), lease: guarded },
          one,
          noWork,
          undefined,
          { open: () => true }
        )
      );
      assert.ok(isLost(exit));
      assert.equal(seen.faults, 1);
      const sent = trips.slice(from);
      assert.equal(sent.length, 3);
      assert.deepEqual([sent[0], sent[2]], [["BEGIN"], ["ROLLBACK"]]);
      assert.ok(sent[1]?.length === 2 && isLeaseCheck(sent[1][0] ?? ""));
    })
  );
});

test.each([
  ["42501", "AuthorizationError"],
  ["23505", "UniqueViolation"],
  ["23514", "ConstraintError"],
  ["55P03", "LockTimeoutError"],
  ["40001", "SerializationError"],
] as const)(
  "a last packet refused with %s keeps its kind, not its words",
  async (code, kind) => {
    await run(() =>
      Effect.gen(function* keepKind() {
        const { sql, token } = yield* setup;
        yield* sql.unsafe(`CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'private words' USING ERRCODE='${code}', DETAIL='private detail'; END $$`);
        yield* sql`CREATE TRIGGER refuse BEFORE INSERT ON written
        FOR EACH ROW EXECUTE FUNCTION refuse()`;
        const failure = yield* Effect.flip(
          fencedWith(token, one, () =>
            Effect.succeed({
              value: undefined,
              last: [
                lastWrite(() => sql`INSERT INTO written VALUES ('value')`),
              ],
            })
          )
        );
        assert.ok(SqlError.isSqlError(failure));
        assert.equal(failure.reason._tag, kind);
        assert.deepEqual(failure.reason.cause, { code });
        assert.equal(failure.reason.operation, "query");
        assert.ok(!/private/u.test(inspect(failure, { depth: null })));
      })
    );
  }
);

test("a late first answer ends the whole transaction and waits with none open", async () => {
  await run((trips) =>
    Effect.gen(function* late() {
      const { sql, token } = yield* setup;
      const { guarded, seen } = confirmed(token);
      let bodies = 0;
      const from = trips.length;
      let openAtSecondWait: readonly string[] | undefined;
      // The pause begins once the first packet is under way.
      const pausing = statement((client) => client`SELECT 1`);
      seen.onWait = () => {
        if (seen.waits === 2) {
          openAtSecondWait = trips.at(-1);
          seen.fresh = true;
        }
      };
      yield* fencedWith(
        guarded,
        (client) => {
          // Building the packet is the last thing before it leaves.
          if (seen.waits === 1) {
            seen.fresh = false;
          }
          return pausing(client);
        },
        () =>
          Effect.gen(function* book() {
            bodies += 1;
            yield* sql`INSERT INTO written VALUES ('once')`;
            return { value: undefined };
          })
      );
      assert.equal(bodies, 1);
      assert.equal(seen.waits, 2);
      assert.deepEqual(openAtSecondWait, ["ROLLBACK"]);
      assert.deepEqual(
        trips
          .slice(from)
          .filter((trip) => /^(?:BEGIN|ROLLBACK|COMMIT)/u.test(trip[0] ?? ""))
          .map((trip) => trip[0]),
        ["BEGIN", "ROLLBACK", "BEGIN", "COMMIT"]
      );
      assert.deepEqual(yield* values, ["once"]);
    })
  );
});

test("a lease that runs out after the writes were decided saves none of them", async () => {
  await run((trips) =>
    Effect.gen(function* tooLate() {
      const { sql, token } = yield* setup;
      const exit = yield* Effect.exit(
        leaseTransaction(
          token,
          one,
          () =>
            Effect.gen(function* decide() {
              yield* within(token, (atEnd) =>
                atEnd(lastWrite(() => sql`INSERT INTO written VALUES ('hook')`))
              );
              yield* expire;
              return {
                value: undefined,
                last: [
                  lastWrite(() => sql`INSERT INTO written VALUES ('own')`),
                ],
              };
            }),
          { sequential: true }
        )
      );
      assert.ok(isLost(exit));
      const last = trips.findLast((trip) => trip.length > 1) ?? [];
      assert.equal(last.length, 3);
      assert.ok(isLeaseCheck(last[2] ?? ""), "the check is the last statement");
      assert.deepEqual(yield* values, []);
    })
  );
});

test("the next transaction on the same connection checks for itself", async () => {
  await run((trips) =>
    Effect.gen(function* again() {
      const { sql, token } = yield* setup;
      yield* joined(
        token,
        within(token, () => write("first"))
      );
      const from = trips.length;
      yield* expire;
      assert.ok(
        isLost(
          yield* Effect.exit(
            joined(
              token,
              within(token, () => write("no"))
            )
          )
        )
      );
      assert.equal(trips.slice(from).flat().filter(isLeaseCheck).length, 1);
      // Ended by a rollback this time, and the proof did not outlive it either.
      assert.ok(
        isLost(
          yield* Effect.exit(
            sql.withTransaction(within(token, () => write("no")))
          )
        )
      );
      assert.deepEqual(yield* values, ["first"]);
    })
  );
});

test("neither a bare check nor one in a savepoint lets work go unchecked", async () => {
  await run(() =>
    Effect.gen(function* bare() {
      const { sql, token } = yield* setup;
      assert.ok(
        isLost(
          yield* Effect.exit(
            sql.withTransaction(
              check(token).pipe(
                Effect.andThen(expire),
                Effect.andThen(within(token, () => write("no")))
              )
            )
          )
        )
      );
      yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp() + interval '1 minute'`;
      // The lock taken in the savepoint goes with it.
      assert.ok(
        isLost(
          yield* Effect.exit(
            sql.withTransaction(
              Effect.exit(
                sql.withTransaction(
                  Effect.andThen(
                    fenced(token, write("gone")),
                    Effect.fail("rolled back")
                  )
                )
              ).pipe(
                Effect.andThen(expire),
                Effect.andThen(within(token, () => write("no")))
              )
            )
          )
        )
      );
      assert.deepEqual(yield* values, []);
    })
  );
});

test("another generation's token is never covered by this one's check", async () => {
  await run(() =>
    Effect.gen(function* other() {
      const { token } = yield* setup;
      const old = { ...token, generation: token.generation + 1 };
      assert.ok(
        isLost(
          yield* Effect.exit(
            joined(
              token,
              within(old, () => write("no"))
            )
          )
        )
      );
      assert.deepEqual(yield* values, []);
    })
  );
});

test("a statement that fails in the middle of a packet leaves nothing behind", async () => {
  await run(() =>
    Effect.gen(function* middle() {
      const { sql, token } = yield* setup;
      const exit = yield* Effect.exit(
        fencedWith(token, one, () =>
          Effect.succeed({
            value: undefined,
            last: [
              lastWrite(() => sql`INSERT INTO written VALUES ('before')`),
              lastWrite(
                () => sql`INSERT INTO written VALUES ((1 / (SELECT 0))::text)`
              ),
              lastWrite(() => sql`INSERT INTO written VALUES ('after')`),
            ],
          })
        )
      );
      assert.ok(Exit.isFailure(exit));
      assert.deepEqual(yield* values, []);
      // The connection is fit for the next one.
      yield* fenced(token, write("next"));
      assert.deepEqual(yield* values, ["next"]);
    })
  );
});

test("a last write that changes too few rows ends the transaction", async () => {
  await run(() =>
    Effect.gen(function* few() {
      const { sql, token } = yield* setup;
      const exit = yield* Effect.exit(
        joined(
          token,
          Effect.gen(function* book() {
            yield* write("first");
            yield* within(token, (atEnd: AtEnd<string>) =>
              atEnd(
                lastWrite(
                  () =>
                    sql`UPDATE written SET value='x' WHERE value='missing' RETURNING value`,
                  Schema.Unknown,
                  (rows) => (rows.length === 1 ? undefined : "too few")
                )
              )
            );
          })
        )
      );
      assert.ok(Exit.isFailure(exit) && !isLost(exit));
      assert.deepEqual(yield* values, []);
    })
  );
});

test("values travel beside the SQL text, whatever is in them", async () => {
  await run((trips) =>
    Effect.gen(function* hostile() {
      const { sql, token } = yield* setup;
      const odd = [
        "'; DROP TABLE written; --",
        '"quoted" $$ $1 $(x)',
        String.raw`back\slash \' \x00 \\`,
      ];
      const written = (index: number) =>
        lastWrite(() => sql`INSERT INTO written VALUES (${odd[index]})`);
      const from = trips.length;
      yield* fencedWith(token, one, () =>
        Effect.succeed({
          value: undefined,
          last: [written(0), written(1), written(2)],
        })
      );
      assert.deepEqual((yield* values).toSorted(), odd.toSorted());
      const texts = trips.slice(from).flat();
      assert.equal(
        texts.filter((text) => text === "INSERT INTO written VALUES ($1)")
          .length,
        odd.length
      );
      assert.ok(
        !texts.some((text) => odd.some((value) => text.includes(value)))
      );
      // PostgreSQL has no text with a zero byte. It refuses, and nothing is saved.
      const zero = yield* Effect.exit(
        fencedWith(token, one, () =>
          Effect.succeed({
            value: undefined,
            last: [
              lastWrite(() => sql`INSERT INTO written VALUES ('beside')`),
              lastWrite(() => sql`INSERT INTO written VALUES (${"a\0b"})`),
            ],
          })
        )
      );
      assert.ok(Exit.isFailure(zero));
      assert.equal((yield* values).length, odd.length);
    })
  );
});

const conflict = new SqlError.SqlError({
  reason: new SqlError.SerializationError({ cause: "retry" }),
});

test("a retry releases the earlier reservation only once its own first answer is in", async () => {
  await run((trips) =>
    Effect.gen(function* retried() {
      const { token } = yield* setup;
      const options = { ...token, check: check(token), lease: token };
      const order: string[] = [];
      let tries = 0;
      const attempt = transactionWith(options, one, () =>
        Effect.gen(function* reserve() {
          tries += 1;
          const register = yield* onRouteRetry(token);
          assert.ok(register);
          register(() => {
            // The packet with this try's check has been answered by now.
            order.push(
              trips.at(-1)?.some(isLeaseCheck) === true
                ? "released after the check"
                : "released too early"
            );
          });
          if (tries === 1) {
            return yield* Effect.fail(conflict);
          }
          return { value: tries };
        })
      );
      assert.equal(yield* attempt, 2);
      assert.deepEqual(order, ["released after the check"]);

      tries = 0;
      order.length = 0;
      const lost = transactionWith(options, one, () =>
        Effect.gen(function* loseLease() {
          tries += 1;
          const register = yield* onRouteRetry(token);
          register?.(() => {
            order.push("released");
          });
          return yield* Effect.fail(conflict);
        })
      );
      assert.ok(Exit.isFailure(yield* Effect.exit(lost)));
      // Three repeats, each releasing the one before, never the last one.
      assert.equal(order.length, tries - 1);
      yield* expire;
      tries = 0;
      order.length = 0;
      assert.ok(Exit.isFailure(yield* Effect.exit(lost)));
      assert.deepEqual({ order, tries }, { order: [], tries: 0 });
    })
  );
});
