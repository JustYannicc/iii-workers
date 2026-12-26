// The writer's one journal read per tick also tells the sampler which slots an
// administrator disconnected: a slot position and a kind, no name, and still
// no answer at all when the writer cannot confirm its lease.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import {
  acquire,
  createLeaseTable,
  release,
} from "iii-effect-adapters/generation";
import { test } from "vitest";

import {
  readRenewalHolds,
  withRenewalEvidence,
} from "../src/team/renewal-holds.ts";
import { postgres } from "./team-postgres.ts";

const slot = {
  provider: "codex",
  account: "private-slot",
  service: false,
  inactive: false,
};
const slots = [
  slot,
  { ...slot, provider: "claude", account: "second" },
  { ...slot, account: "service-slot", service: true },
];
const withdrawn = { kind: "admin_disconnected" } as const;

test("a disconnect replaces an uncertain renewal with one quiet entry for its slot", async () => {
  await Effect.runPromise(
    Effect.gen(function* journal() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      const pool = randomUUID();
      const token = yield* acquire(pool, randomUUID(), 60_000);
      const input = { token, slots, key: randomUUID() };
      const read = readRenewalHolds(input, () => true);
      yield* sql`CREATE TABLE pool_account_audit(
    pool text,account text,id uuid,operation text,outcome text,phase text,
    claim_digest text, reconciled_at timestamptz,
    started_at timestamptz NOT NULL DEFAULT clock_timestamp())`;
      const renewal = randomUUID();
      yield* sql`INSERT INTO pool_account_audit(pool,account,id,operation,outcome,phase,claim_digest,reconciled_at) VALUES
    (${pool},${slot.account},${renewal},'refresh','uncertain','claimed',NULL,NULL),
    (${pool},'service-slot',gen_random_uuid(),'account.retire',NULL,'disconnecting',NULL,NULL)`;
      const before = yield* read;
      assert.equal(before?.length, 1);
      assert.match(before?.[0]?.occurrence ?? "", /^[0-9a-f]{64}$/u);
      // As the disconnect does it: one transaction reconciles the renewal and
      // takes the hold.
      yield* sql.withTransaction(
        sql`UPDATE pool_account_audit SET reconciled_at=now() WHERE id=${renewal}`.pipe(
          Effect.andThen(
            sql`INSERT INTO pool_account_audit(pool,account,id,operation,outcome,phase,claim_digest,reconciled_at) VALUES
    (${pool},${slot.account},gen_random_uuid(),'account.retire',NULL,'disconnecting',NULL,NULL)`
          )
        )
      );
      assert.deepEqual(yield* read, [{ slot: 0, ...withdrawn }]);
      yield* sql`UPDATE pool_account_audit SET phase='disconnected',outcome='applied'
        WHERE operation='account.retire' AND account=${slot.account}`;
      const settled = yield* read;
      assert.deepEqual(settled, [{ slot: 0, ...withdrawn }]);
      assert.ok(!JSON.stringify(settled).includes(slot.account));
      // Even with an unreconciled renewal beside it, one entry per slot.
      yield* sql`INSERT INTO pool_account_audit(pool,account,id,operation,outcome,phase,claim_digest,reconciled_at) VALUES
    (${pool},${slot.account},gen_random_uuid(),'refresh','uncertain','pending',NULL,NULL)`;
      assert.deepEqual(yield* read, [{ slot: 0, ...withdrawn }]);
      // A fresh sign-in supersedes the disconnect: the slot is no longer held.
      yield* sql`DELETE FROM pool_account_audit WHERE operation='refresh'`;
      yield* sql`UPDATE pool_account_audit SET phase='superseded'
        WHERE operation='account.retire' AND account=${slot.account}`;
      assert.deepEqual(yield* read, []);
      // No answer at all when the writer cannot confirm its lease.
      assert.equal(yield* readRenewalHolds(input, () => false), null);
      yield* release(token);
      assert.equal(yield* read, null);
    }).pipe(Effect.provide(postgres))
  );
});

test("the sampler marks a disconnected slot held, quietly, and only from the writer", async () => {
  const row = {
    ...slot,
    status: "connected" as const,
    method: "loopback" as const,
    observedAt: 1,
  };
  const read = async (answer: Parameters<typeof withRenewalEvidence>[2]) =>
    await Effect.runPromise(withRenewalEvidence(slots, [row], answer));
  const held = await read(Effect.succeed([{ slot: 0, ...withdrawn }]));
  assert.equal(held[0]?.status, "unavailable");
  const [first] = held;
  assert.ok(first !== undefined && "hold" in first);
  assert.deepEqual(first.hold, withdrawn);
  const occurrence = "a".repeat(64);
  // Two entries for one slot are not a confirmed answer.
  const twice = await read(
    Effect.succeed([
      { slot: 0, ...withdrawn },
      { slot: 0, occurrence },
    ])
  );
  assert.equal(twice[0]?.status, "unavailable");
  assert.ok(!("hold" in (twice[0] ?? {})));
});
