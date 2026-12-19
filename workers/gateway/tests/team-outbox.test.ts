import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import { Effect, Layer } from "effect";
import { CurrentInvocation, testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import { quarter } from "ledger/contracts";
import { test } from "vitest";

import { openOutbox } from "../src/team/outbox.ts";
import { coverage } from "../src/team/usage-coverage.ts";
import { completed, provisional, readPending } from "../src/team/usage-turn.ts";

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
      teams: [],
      cells: [],
      poolSafe: false,
      segments: true,
    },
    deliveries: [],
  });
});
