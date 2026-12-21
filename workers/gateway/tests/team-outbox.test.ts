import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import { Effect, Layer } from "effect";
import { CurrentInvocation, testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import { quarter } from "ledger/contracts";
import { afterEach, test, vi } from "vitest";

import { openOutbox } from "../src/team/outbox.ts";
import { coverage } from "../src/team/usage-coverage.ts";
import { completed, provisional, readPending } from "../src/team/usage-turn.ts";
import { writer, end, usage } from "./team-usage-writer.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});
const token = { pool: randomUUID(), owner: randomUUID(), generation: 1 };
const ticket = {
  id: randomUUID(),
  account: randomUUID(),
  provider: "lab",
  model: "tiny",
  peakStreams: 1,
};
const sample = {
  input: 20,
  output: 13,
  cacheRead: 4,
  cacheWrite: 3,
  generationMs: 145,
  firstTokenMs: 9,
  failed: false,
};
const initial = provisional(ticket, "team", quarter, 37);

test("an engine SQL adapter cannot receive a lease or usage", async () => {
  const db = sqlLayer({ dialect: "postgres" }).pipe(Layer.provide(testLayer()));
  const failure = await Effect.runPromise(
    openOutbox(token).pipe(Effect.flip, Effect.provide(db))
  );
  assert.equal(failure._tag, "InvalidAttempt");
});

test("reject an invocation before connecting and bound private driver failures", async () => {
  let attempted = false;
  const marker = randomUUID();
  const db = PgClient.layer({
    minConnections: 0,
    stream: () => {
      attempted = true;
      throw new Error(marker);
    },
  });
  const blocked = await Effect.runPromise(
    openOutbox(token).pipe(
      Effect.provideService(CurrentInvocation, {
        functionId: "example::read",
        invocationId: randomUUID(),
        caller: undefined,
        within: undefined,
        payload: {},
      }),
      Effect.flip,
      Effect.provide(db)
    )
  );
  assert.equal(blocked._tag, "InvalidAttempt");
  assert.equal(attempted, false);
  const failure = await Effect.runPromise(
    openOutbox(token).pipe(Effect.flip, Effect.provide(db))
  );
  assert.equal(attempted, true);
  assert.equal(failure._tag, "PrivateSqlError");
  for (const value of [token.pool, token.owner, marker]) {
    assert.ok(!JSON.stringify(failure).includes(value));
  }
});

test("stored turns omit account details and bound provider measurements", async () => {
  const delivery = await Effect.runPromise(initial);
  assert.ok(!JSON.stringify(delivery).includes(ticket.account));
  assert.equal(delivery.turn.waitMs, 50);
  assert.equal(delivery.turn.status, "interrupted");
  const ok = await Effect.runPromise(completed(delivery, "ok", true, sample));
  assert.equal(ok.turn.latencyMs, 10);
  assert.equal(ok.turn.generationMs, 200);
  const inconsistent = await Effect.runPromise(
    completed(delivery, "ok", true, { ...sample, cacheWrite: 17 })
  );
  assert.equal(inconsistent.turn.input, 20);
  assert.equal(inconsistent.turn.cacheRead, null);
  assert.equal(inconsistent.turn.cacheWrite, null);
  for (const input of [-1, 0.25, Number.NaN, 2_147_483_648]) {
    const bad = Effect.runSync(
      completed(delivery, "failed", true, { ...sample, input })
    );
    assert.equal(bad.turn.input, null);
    assert.equal(bad.turn.output, null);
  }
  const denied = await Effect.runPromise(completed(delivery, "denied", true));
  assert.equal(denied.turn.actualUsd, 0);
  assert.equal(denied.turn.input, 0);
  assert.equal(
    await Effect.runPromise(
      Effect.isFailure(
        readPending({ delivery: ticket.id, bucket: 0, turn: delivery.turn })
      )
    ),
    true
  );
});

test("unconfirmed admissions and lost deliveries leave gaps across clock corrections", async () => {
  const delivery = await Effect.runPromise(initial);
  const history = coverage(quarter);
  const confirmation = history.reserve(delivery, randomUUID());
  assert.ok(Effect.isEffect(confirmation));
  history.observe(2 * quarter);
  history.observe(quarter);
  assert.equal(history.candidate(), undefined);
  history.advance();
  history.lose(2 * quarter);
  history.observe(4 * quarter);
  assert.equal(history.candidate(), undefined);
  history.advance();
  assert.deepEqual(history.candidate(), {
    certificate: {
      bucket: 3 * quarter,
      witnessVersion: 1,
      teams: [],
      cells: [],
      poolSafe: false,
      segments: true,
    },
    deliveries: [],
  });
});

const bucket = end - quarter;

test("one completed request and two denials cannot certify a quarter", async () => {
  const pool = writer();
  const first = await pool.admit(bucket, "first");
  const second = await pool.admit(bucket, "second");
  const third = await pool.admit(bucket, "third");
  const outcomes = [
    Effect.runSync(completed(first, "ok", true, usage)),
    Effect.runSync(completed(second, "denied", true)),
    Effect.runSync(completed(third, "denied", true)),
  ] as const;
  await pool.settle(outcomes[0], "first");
  await pool.settle(outcomes[1], "second");
  await pool.settle(outcomes[2], "third");
  assert.deepEqual(
    outcomes.map(({ turn }) => [turn.input, turn.output]),
    [
      [7, 2],
      [0, 0],
      [0, 0],
    ]
  );
  assert.deepEqual(pool.close(), {
    bucket,
    witnessVersion: 1,
    poolSafe: false,
    poolDaySafe: false,
    teams: [],
    segments: false,
    cells: [],
  });
});

const pair = async () => {
  const pool = writer();
  await pool.add(bucket, "first");
  await pool.add(bucket, "second");
  return pool;
};

test.each([false, true])(
  "a retry supplies a witness only with a positive final attempt = %s",
  async (finished) => {
    const pool = await pair();
    const attempt = await pool.admit(bucket, "third");
    await pool.settle(
      Effect.runSync(completed(attempt, "throttled", false, usage)),
      "third"
    );
    if (finished) {
      await pool.add(bucket, "third");
    }
    const seal = pool.close();
    assert.equal(seal.poolSafe, finished);
    assert.equal(seal.poolDaySafe, finished);
    assert.equal(seal.segments, finished);
    assert.deepEqual(seal.teams, finished ? ["alpha"] : []);
    assert.deepEqual(
      seal.cells,
      finished ? [{ team: "alpha", provider: "lab", model: "small" }] : []
    );
  }
);

test.each([
  { input: 0, output: 0, qualifies: false },
  { input: 0, output: 1, qualifies: true },
  { input: 1, output: 0, qualifies: true },
  { input: 1, output: null, qualifies: false },
  { input: null, output: 1, qualifies: false },
  { input: null, output: null, qualifies: false },
])(
  "known positive usage requires both counts ($input, $output)",
  async ({ input, output, qualifies }) => {
    const pool = await pair();
    const delivery = await pool.admit(bucket, "third");
    await pool.settle(
      Effect.runSync(
        completed(delivery, "ok", true, { ...usage, input, output })
      ),
      "third"
    );
    const seal = pool.close();
    assert.equal(seal.poolSafe, qualifies);
    assert.equal(seal.poolDaySafe, qualifies);
  }
);

test("denied owners cannot turn two contributors into three", async () => {
  const pool = await pair();
  await Promise.all(
    Array.from({ length: 12 }, async () => {
      const owner = randomUUID();
      const delivery = await pool.admit(bucket, owner);
      await pool.settle(
        Effect.runSync(completed(delivery, "denied", true, usage)),
        owner
      );
    })
  );
  assert.equal(pool.close().poolSafe, false);
});

test("an in-flight attempt cannot join a frozen quarter even after a clock correction", async () => {
  const pool = await pair();
  const late = await pool.admit(bucket, "third");
  pool.history.observe(end);
  await pool.settle(
    Effect.runSync(completed(late, "ok", true, usage)),
    "third"
  );
  const seal = pool.close();
  assert.equal(seal.poolSafe, false);
  assert.equal(seal.poolDaySafe, false);
});

test("settlement must match the admitted owner and cell", async () => {
  const pool = await pair();
  const first = await pool.admit(bucket, "first");
  await pool.settle(
    Effect.runSync(completed(first, "ok", true, usage)),
    "third"
  );
  const other = await pool.admit(bucket, "third");
  await pool.settle(
    Effect.runSync(
      completed(
        { ...other, turn: { ...other.turn, model: "different" } },
        "ok",
        true,
        usage
      )
    ),
    "third"
  );
  const seal = pool.close();
  assert.equal(seal.poolSafe, false);
  assert.equal(seal.poolDaySafe, false);
});

test("a flushed denial may beat its confirmation, but a lost callback eventually leaves a gap", async () => {
  const history = coverage(quarter);
  const delivery = await Effect.runPromise(initial);
  assert.ok(Effect.isEffect(history.reserve(delivery, "one")));
  history.observe(2 * quarter);
  assert.equal(history.confirming(2 * quarter), true);
  assert.equal(history.confirming(2 * quarter + 99), true);
  assert.equal(history.confirming(2 * quarter + 100), false);
  assert.equal(history.candidate(), undefined);
});
