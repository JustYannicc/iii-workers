// Run only on an empty disposable PostgreSQL database. See team/outbox.md.
import "iii-effect/private";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeSync } from "node:fs";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import {
  createLeaseTable,
  fenced,
  release,
} from "iii-effect-adapters/generation";
import type { Turn } from "ledger/contracts";
import { record } from "ledger/ingest";

import type { Ticket } from "../src/routing/router.ts";
import { observeAnswer } from "../src/team/answer.ts";
import { open, pg, pool, principal, request } from "./routing-usage-fixture.ts";

const crashCode = 73;
const dispatch = (key: string) =>
  Effect.gen(function* dispatchTurns() {
    const sql = yield* SqlClient.SqlClient;
    assert.deepEqual(
      yield* sql`SELECT tablename FROM pg_tables WHERE schemaname='public'`,
      []
    );
    yield* createLeaseTable;
    const { router, writer } = yield* open(key);
    const begin = (t: Ticket) =>
      writer.begin(t, principal.team, principal.caller, 0);
    const send = (t: Ticket) =>
      Effect.tap(router.checkDispatch(t, principal, request.model), () =>
        Effect.sync(() => writeSync(1, `${t.id} `))
      );

    // A definite rejection before output allows one retry. Its usage is unknown.
    const first = yield* router.admit(request, begin);
    yield* send(first);
    const second = yield* router.retry(
      first,
      { kind: "rejected", retryAfterSeconds: 30 },
      request,
      (next) =>
        Effect.andThen(
          writer.finish(first.id, "throttled", undefined, "retried"),
          begin(next)
        ),
      writer.finish(first.id, "throttled", undefined, "reselecting")
    );
    assert.notEqual(first.account, second.account);
    assert.notEqual(first.id, second.id);
    assert.equal(second.attempt, 2);
    yield* send(second);
    const success = router.finish(
      second,
      { kind: "completed", actual: { requests: 1 } },
      writer.finish(second.id, "ok", {
        input: 20,
        output: 7,
        cacheRead: 5,
        cacheWrite: 2,
        firstTokenMs: 10,
        generationMs: 100,
        failed: false,
      })
    );
    yield* success;
    assert.equal((yield* Effect.flip(success)).reason, "conflict");

    // A different turn lost its response. Exit inside settlement before commit.
    const lost = yield* router.admit(
      { ...request, estimate: { requests: 7 } },
      begin
    );
    yield* send(lost);
    const live = yield* router.snapshot;
    assert.deepEqual(
      live.charges.map((c) => [c.bucket, c.amount, c.settledAt === null]),
      [
        [second.account, 1, false],
        [lost.account, 7, true],
      ]
    );
    yield* router.finish(
      lost,
      { kind: "interrupted" },
      Effect.andThen(
        writer.finish(lost.id, "interrupted"),
        Effect.sync(() => process.exit(crashCode))
      )
    );
  });

interface Attempt {
  readonly delivery: string;
  readonly turn: Turn;
}

const assertUnknown = (turn: Turn) => {
  assert.deepEqual(
    [turn.input, turn.output, turn.cacheRead, turn.cacheWrite],
    [null, null, null, null]
  );
};

// The provider finishes after takeover. No relay or downstream client is involved.
const streamAcrossTakeover = (
  key: string,
  owner: Effect.Success<ReturnType<typeof open>>
) =>
  Effect.scoped(
    Effect.gen(function* loseLease() {
      const sql = yield* SqlClient.SqlClient;
      const attempts = sql<
        Attempt & { estimate: number | null }
      >`SELECT delivery,turn,estimate FROM ledger_attempts ORDER BY delivery`;
      const before = yield* attempts;
      const ticket = yield* owner.router.admit(request, (t) =>
        owner.writer.begin(t, principal.team, principal.caller, 0)
      );
      yield* owner.router.checkDispatch(ticket, principal, request.model);
      const stream = observeAnswer("/v1/responses", true, 0);
      stream.feed(
        Buffer.from(
          'data: {"type":"response.output_text.delta","delta":"a"}\n\n'
        ),
        10
      );
      assert.equal(yield* owner.writer.flush, 0);

      const successor = yield* Layer.build(pg());
      const run = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
        Effect.provideContext(effect, successor);
      yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp() WHERE pool=${pool}`;
      const next = yield* run(open(key));
      assert.equal(next.token.generation, owner.token.generation + 1);

      stream.feed(
        Buffer.from(
          'data: {"type":"response.completed","response":{"usage":{"input_tokens":12,"output_tokens":3}}}\n\n'
        ),
        90
      );
      const late = stream.done(100);
      assert.deepEqual(
        [
          late.failed,
          late.firstTokenMs,
          late.generationMs,
          late.input,
          late.output,
        ],
        [false, 10, 80, 12, 3]
      );
      const finish = owner.writer.finish(ticket.id, "ok", late);
      const settle = owner.router.finish(
        ticket,
        { kind: "completed", actual: { requests: 1 } },
        finish
      );
      assert.equal((yield* Effect.flip(settle)).reason, "unavailable");
      assert.equal(
        (yield* Effect.flip(sql.withTransaction(finish)))._tag,
        "LeaseLost"
      );
      assert.equal((yield* Effect.flip(owner.writer.flush))._tag, "LeaseLost");
      const replay = next.router.checkDispatch(
        ticket,
        principal,
        request.model
      );
      assert.equal((yield* Effect.flip(run(replay))).reason, "conflict");
      assert.equal(yield* run(next.writer.flush), 1);
      assert.equal(yield* run(next.writer.flush), 0);

      const rows = yield* attempts;
      assert.deepEqual(
        rows.filter((r) => r.delivery !== ticket.id),
        before
      );
      const matches = rows.filter((r) => r.delivery === ticket.id);
      assert.equal(matches.length, 1);
      const [recovered] = matches;
      assert.ok(recovered);
      assert.equal(recovered.turn.status, "interrupted");
      assert.equal(recovered.turn.final, true);
      assertUnknown(recovered.turn);
      assert.equal(recovered.turn.actualUsd, null);
      assert.equal(recovered.estimate, null);
      assert.deepEqual(yield* sql`SELECT delivery FROM gateway_outbox`, []);
      assert.equal((yield* Effect.flip(settle)).reason, "unavailable");
      assert.deepEqual(yield* attempts, rows);
    })
  );

export const recover = (key: string) =>
  Effect.gen(function* recoverTurns() {
    const sql = yield* SqlClient.SqlClient;
    const child = spawnSync(
      process.execPath,
      [import.meta.filename, "dispatch"],
      {
        timeout: 30_000,
        encoding: "utf-8",
        env: { ...process.env, OUTBOX_TEST_KEY: key },
        stdio: ["ignore", "pipe", "inherit"],
      }
    );
    assert.equal(child.status, crashCode);
    const dispatched = child.stdout.trim().split(" ");
    assert.equal(dispatched.length, 3);
    const [first, second, lost] = dispatched;
    assert.ok(
      first !== undefined && second !== undefined && lost !== undefined
    );
    const pending = sql<
      Attempt & { ready: boolean }
    >`SELECT delivery,turn,ready FROM gateway_outbox ORDER BY delivery`;
    const recorded = sql<Attempt>`SELECT delivery,turn FROM ledger_attempts ORDER BY delivery`;
    const before = yield* pending;
    assert.equal(before.length, 3);
    assert.equal(before.find((row) => row.delivery === lost)?.ready, false);
    assert.equal(before.find((row) => row.delivery === first)?.ready, true);
    assert.equal(before.find((row) => row.delivery === second)?.ready, true);
    assert.deepEqual(yield* recorded, []);
    yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp() WHERE pool=${pool}`;
    const replacement = yield* open(key);
    const { writer, router, token } = replacement;
    assert.equal(token.generation, 2);
    const expected = before.map(({ delivery, turn }) => ({ delivery, turn }));
    assert.deepEqual(
      yield* pending,
      expected.map((row) => ({ ...row, ready: true }))
    );
    const snapshot = yield* router.snapshot;
    assert.ok(snapshot.charges.every((c) => c.settledAt !== null));
    assert.equal(
      snapshot.charges.reduce((sum, c) => sum + c.amount, 0),
      8
    );

    // Prices in USD per million tokens. Only the completed answer is priceable.
    const rates = {
      [JSON.stringify([request.provider, request.model])]: {
        input: 2,
        cache_read: 1,
        cache_write: 3,
        output: 4,
      },
    };
    yield* sql`INSERT INTO ledger_rates(retrieved,hash,rates)
      SELECT min(bucket),'example',${JSON.stringify(rates)}::jsonb FROM gateway_outbox`;
    const priced = sql`SELECT delivery,estimate FROM ledger_attempts WHERE estimate IS NOT NULL`;
    const estimates = [
      { delivery: second, estimate: (13 * 2 + 5 + 2 * 3 + 7 * 4) / 1_000_000 },
    ];

    return {
      key,
      writer,
      token,
      first,
      second,
      lost,
      pending,
      recorded,
      expected,
      priced,
      estimates,
      snapshot,
    };
  });

type Recovery = Effect.Success<ReturnType<typeof recover>>;
export const verifyTakeover = (recovery: Recovery, redeliveries: 0 | 1) =>
  Effect.gen(function* verifyReplacement() {
    const {
      key,
      writer,
      first,
      second,
      lost,
      pending,
      recorded,
      expected,
      priced,
      estimates,
      snapshot,
    } = recovery;
    const next = yield* open(key);
    assert.equal(next.token.generation, 3);
    assert.equal((yield* Effect.flip(writer.flush))._tag, "LeaseLost");
    assert.equal(yield* next.writer.flush, redeliveries);
    assert.equal(yield* next.writer.flush, 0);
    assert.deepEqual(yield* pending, []);
    assert.deepEqual(yield* priced, estimates);
    const rows = yield* recorded;
    assert.deepEqual(rows, expected);
    const rejected = rows.find((row) => row.delivery === first)?.turn;
    assert.equal(rejected?.status, "throttled");
    assert.equal(rejected.final, false);
    assertUnknown(rejected);
    const answer = rows.find((row) => row.delivery === second)?.turn;
    assert.equal(answer?.status, "ok");
    assert.equal(answer.final, true);
    assert.deepEqual(
      [answer.input, answer.output, answer.cacheRead, answer.cacheWrite],
      [20, 7, 5, 2]
    );
    const interrupted = rows.find((row) => row.delivery === lost)?.turn;
    assert.equal(interrupted?.status, "interrupted");
    assert.equal(interrupted.final, true);
    assertUnknown(interrupted);
    assert.ok(rows.every((row) => row.turn.actualUsd === null));
    const final = yield* next.router.snapshot;
    assert.deepEqual(final.charges, snapshot.charges);
    assert.ok(final.streams.every((s) => s.count === 0));
    return next;
  });

const replay = Effect.gen(function* replayDelivery() {
  const sql = yield* SqlClient.SqlClient;
  const recovery = yield* recover(randomUUID());
  const {
    writer,
    token,
    second,
    pending,
    recorded,
    expected,
    priced,
    estimates,
  } = recovery;
  // Fail the delete after Ledger's insert. Both must roll back together.
  yield* sql`CREATE TABLE stop_delete(delivery uuid REFERENCES gateway_outbox)`;
  yield* sql`INSERT INTO stop_delete SELECT delivery FROM gateway_outbox`;
  assert.equal((yield* Effect.flip(writer.flush))._tag, "PrivateSqlError");
  assert.deepEqual(yield* recorded, []);
  assert.deepEqual(
    yield* pending,
    expected.map((row) => ({ ...row, ready: true }))
  );
  yield* sql`DROP TABLE stop_delete`;

  assert.equal(yield* writer.flush, 3);
  assert.deepEqual(yield* pending, []);
  assert.deepEqual(yield* recorded, expected);

  assert.deepEqual(yield* priced, estimates);

  // Replay the same receipt directly, then simulate a redelivery after takeover.
  const completed = expected.find((row) => row.delivery === second);
  assert.ok(completed);
  const receipt = { deliveryId: second, turn: completed.turn };
  assert.equal((yield* fenced(token, record(receipt))).duplicate, true);
  yield* sql`INSERT INTO gateway_outbox(delivery,bucket,turn,ready)
      SELECT delivery,bucket,turn,true FROM ledger_attempts WHERE delivery=${second}`;
  yield* release(token);
  const next = yield* verifyTakeover(recovery, 1);
  yield* streamAcrossTakeover(recovery.key, next);
});

if (import.meta.main) {
  const childKey = process.env.OUTBOX_TEST_KEY;
  const test =
    process.argv[2] === "dispatch" && childKey !== undefined
      ? dispatch(childKey)
      : replay;
  await Effect.runPromise(test.pipe(Effect.provide(pg())));
}
