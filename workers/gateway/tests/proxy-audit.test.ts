import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import { Effect, Layer, Stream } from "effect";
import { SqlClient } from "effect/sql";
import { CurrentInvocation, testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import { test } from "vitest";

import { accountAudit } from "../src/proxy/account-audit.ts";

const unexpected = () => Effect.die("unexpected query");
const token = { pool: randomUUID(), owner: randomUUID(), generation: 1 };
const offline = () => {
  let attempted = false;
  const acquireError = randomUUID();
  const database = PgClient.layer({
    minConnections: 0,
    stream: () => {
      attempted = true;
      throw new Error(acquireError);
    },
  });
  return { acquireError, attempted: () => attempted, database };
};

test("a PostgreSQL dialect through the engine cannot open the private journal", async () => {
  const database = sqlLayer({ dialect: "postgres" }).pipe(
    Layer.provide(testLayer())
  );
  const failure = await Effect.runPromise(
    accountAudit(token).pipe(Effect.flip, Effect.provide(database))
  );
  assert.equal(failure._tag, "AccountBlocked");
});

test("the account journal refuses invocation context before opening a transaction", async () => {
  const { attempted, database } = offline();
  const failure = await Effect.runPromise(
    accountAudit(token).pipe(
      Effect.provideService(CurrentInvocation, {
        functionId: "example::read",
        invocationId: randomUUID(),
        caller: undefined,
        within: undefined,
        payload: { account: randomUUID() },
      }),
      Effect.flip,
      Effect.provide(database)
    )
  );
  assert.equal(failure._tag, "AccountBlocked");
  assert.equal(attempted(), false);
});

test("the account journal cannot borrow a transaction or commit a savepoint", async () => {
  const { attempted, database } = offline();
  const check = Effect.gen(function* nested() {
    const sql = yield* SqlClient.SqlClient;
    return yield* accountAudit(token).pipe(
      Effect.provideService(sql.transactionService, [
        {
          execute: unexpected,
          executeRaw: unexpected,
          executeStream: () => Stream.die("unexpected stream"),
          executeUnprepared: unexpected,
          executeValues: unexpected,
          executeValuesUnprepared: unexpected,
        },
        0,
      ]),
      Effect.flip
    );
  });
  const failure = await Effect.runPromise(check.pipe(Effect.provide(database)));
  assert.equal(failure._tag, "AccountBlocked");
  assert.equal(attempted(), false);
});

test("a private connection failure exposes neither driver detail nor lease identity", async () => {
  const { acquireError, attempted, database } = offline();
  const failure = await Effect.runPromise(
    accountAudit(token).pipe(Effect.flip, Effect.provide(database))
  );
  assert.equal(attempted(), true);
  assert.equal(failure._tag, "PrivateSqlError");
  const details = JSON.stringify(failure);
  for (const value of [acquireError, token.owner, token.pool]) {
    assert.equal(details.includes(value), false);
  }
});
