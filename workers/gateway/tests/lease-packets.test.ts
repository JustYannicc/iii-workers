// A transaction whose first lease check travels with its first reads, and whose
// last one travels behind its last writes. Each case breaks one of them.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Exit, Schema } from "effect";
import { SqlClient, SqlError } from "effect/sql";
import {
  acquire,
  atEnd,
  check,
  createLeaseTable,
  fenced,
  fencedWith,
  LeaseLost,
  withConfirmation,
  within,
} from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { both, question, statement } from "iii-effect-adapters/questions";
import { test } from "vitest";

import { onRouteRetry, transactionWith } from "../src/routing/transaction.ts";
import { packetReader } from "./postgres-packets.ts";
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
const values = SqlClient.SqlClient.use((sql) =>
  sql<{ value: string }>`SELECT value FROM written ORDER BY value`.pipe(
    Effect.map((rows) => rows.map(({ value }) => value))
  )
);
const write = (value: string) =>
  SqlClient.SqlClient.use((sql) => sql`INSERT INTO written VALUES (${value})`);
const one = statement((sql) => sql`SELECT 1 AS one`);
const noWork = () => Effect.succeed({ value: undefined });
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
        fencedWith(token, one, () =>
          Effect.gen(function* decide() {
            yield* atEnd(
              token,
              statement(() => sql`INSERT INTO written VALUES ('hook')`)
            );
            yield* expire;
            return {
              value: undefined,
              last: statement(() => sql`INSERT INTO written VALUES ('own')`),
            };
          })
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
      yield* fenced(token, within(token, write("first")));
      const from = trips.length;
      yield* expire;
      assert.ok(
        isLost(yield* Effect.exit(fenced(token, within(token, write("no")))))
      );
      assert.equal(trips.slice(from).flat().filter(isLeaseCheck).length, 1);
      // Ended by a rollback this time, and the proof did not outlive it either.
      assert.ok(
        isLost(
          yield* Effect.exit(sql.withTransaction(within(token, write("no"))))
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
                Effect.andThen(within(token, write("no")))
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
                Effect.andThen(within(token, write("no")))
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
        isLost(yield* Effect.exit(fenced(token, within(old, write("no")))))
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
            last: both(
              statement(() => sql`INSERT INTO written VALUES ('before')`),
              both(
                statement(
                  () => sql`INSERT INTO written VALUES ((1 / (SELECT 0))::text)`
                ),
                statement(() => sql`INSERT INTO written VALUES ('after')`)
              )
            ),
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
        fenced(
          token,
          Effect.gen(function* book() {
            yield* write("first");
            yield* atEnd(
              token,
              question(
                () =>
                  sql`UPDATE written SET value='x' WHERE value='missing' RETURNING value`,
                Schema.Unknown,
                (rows) =>
                  rows.length === 1 ? Effect.void : Effect.fail("too few")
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
        statement(() => sql`INSERT INTO written VALUES (${odd[index]})`);
      const from = trips.length;
      yield* fencedWith(token, one, () =>
        Effect.succeed({
          value: undefined,
          last: both(written(0), both(written(1), written(2))),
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
            last: both(
              statement(() => sql`INSERT INTO written VALUES ('beside')`),
              statement(() => sql`INSERT INTO written VALUES (${"a\0b"})`)
            ),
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
