// Against a fresh, disposable database on a random loopback port only.
// Proves the intake's insert-once rule on PostgreSQL: concurrent identical
// puts store one row and answer one duplicate, concurrent conflicting puts
// store one row and refuse the other, a stored row is never replaced, and a
// new capture removes rows past the maximum age. Keys and pools are synthetic.
import "iii-effect/private";
import assert from "node:assert/strict";

import { PgClient } from "@effect/sql-pg";
import { Cause, Effect, Exit, Redacted, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import type { EvidenceRefused } from "../src/contracts.ts";
import { evidenceTable, putEvidence } from "../src/evidence-intake.ts";
import { capture, hour, newId, trust } from "../tests/evidence-fixture.ts";

const port = Number(process.env.LEDGER_TEST_PORT);
const password = process.env.LEDGER_TEST_PASSWORD;
assert.ok(
  Number.isInteger(port) &&
    port > 1024 &&
    port !== 5432 &&
    port <= 65_535 &&
    password !== undefined &&
    password.length > 0
);
// A pool of its own per put, as the worker provides one per call, so
// concurrent puts race on separate connections.
const pg = PgClient.layer({
  database: "postgres",
  host: "127.0.0.1",
  port,
  username: "postgres",
  password: Redacted.make(password),
});
const intake = { trust, database: pg };
const note = (line: string) => {
  process.stdout.write(`PASS ${line}\n`);
};
const rounds = 25;

const outcome = (exit: Exit.Exit<{ duplicate: boolean }, EvidenceRefused>) => {
  if (Exit.isSuccess(exit)) {
    return exit.value.duplicate ? "duplicate" : "stored";
  }
  const [reason] = exit.cause.reasons;
  return reason !== undefined && Cause.isFailReason(reason)
    ? reason.error.reason
    : "defect";
};

const together = (inputs: readonly { message: string; signature: string }[]) =>
  Effect.all(
    inputs.map((input) =>
      // A gate per put: what is raced here is PostgreSQL's insert-once rule,
      // as two Ledger processes would race it, not the in-process gate.
      Effect.exit(putEvidence(intake, input, Semaphore.makeUnsafe(1)))
    ),
    { concurrency: "unbounded" }
  ).pipe(Effect.map((exits) => exits.map(outcome).toSorted()));

const program = Effect.gen(function* proveIntake() {
  const sql = yield* SqlClient.SqlClient;
  assert.deepEqual(
    yield* sql`SELECT tablename FROM pg_tables WHERE schemaname='public'`,
    []
  );
  yield* evidenceTable;
  const storedRow = (id: string) =>
    sql<{ message: string }>`SELECT message FROM ledger_evidence
      WHERE cutoff_id = ${id}`;

  for (let round = 0; round < rounds; round += 1) {
    const one = capture();
    assert.deepEqual(yield* together([one, one]), ["duplicate", "stored"]);
    assert.deepEqual(yield* storedRow(one.cutoffId), [
      { message: one.message },
    ]);
  }
  note(`two concurrent identical puts store one row, ${rounds} rounds`);

  const many = capture();
  const answers = yield* together(Array.from({ length: 8 }, () => many));
  assert.deepEqual(answers, [
    ...Array.from({ length: 7 }, () => "duplicate"),
    "stored",
  ]);
  note("eight concurrent identical puts store one row");

  for (let round = 0; round < rounds; round += 1) {
    const cutoffId = newId();
    const a = capture({ cutoffId, fencedAtMs: Date.now() - 60_000 });
    const b = capture({ cutoffId, fencedAtMs: Date.now() - 50_000 });
    assert.notEqual(a.message, b.message);
    assert.deepEqual(yield* together([a, b]), ["conflict", "stored"]);
    const rows = yield* storedRow(cutoffId);
    assert.equal(rows.length, 1);
    const winner = rows[0]?.message === a.message ? a : b;
    assert.equal(rows[0]?.message, winner.message);
    // The winner answers duplicate, the loser still conflicts.
    const loser = winner === a ? b : a;
    assert.deepEqual(yield* together([winner]), ["duplicate"]);
    assert.deepEqual(yield* together([loser]), ["conflict"]);
    assert.deepEqual(yield* storedRow(cutoffId), [{ message: winner.message }]);
  }
  note(
    `two concurrent conflicting puts store one row and never replace it, ${rounds} rounds`
  );

  const [before] = yield* sql<{ n: number }>`SELECT count(*)::int AS n
    FROM ledger_evidence`;
  yield* sql`INSERT INTO ledger_evidence(cutoff_id,captured,fenced,digest,message,signature)
    VALUES (${newId()}, 1, ${Date.now() - trust.maxAgeMs - 2 * hour}, 'x', 'x', 'x')`;
  assert.deepEqual(yield* together([capture()]), ["stored"]);
  const [after] = yield* sql<{ n: number; oldest: number }>`SELECT
    count(*)::int AS n, min(fenced)::float8 AS oldest FROM ledger_evidence`;
  assert.equal(after?.n, (before?.n ?? 0) + 1);
  assert.ok((after?.oldest ?? 0) >= Date.now() - trust.maxAgeMs - hour);
  note("a new capture removes rows past the maximum age and its tail");

  const forged = capture({ cutoffId: newId(), pool: "elsewhere" });
  assert.deepEqual(yield* together([forged]), ["invalid"]);
  assert.deepEqual(yield* storedRow(forged.cutoffId), []);
  note("a capture for another pool is refused and not stored");
});

await Effect.runPromise(
  program.pipe(Effect.provide(pg), Effect.timeout("120 seconds"))
);
