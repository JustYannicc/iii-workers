import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import {
  acquire,
  createLeaseTable,
  release,
  withConfirmation,
} from "iii-effect-adapters/generation";
import { test } from "vitest";

import {
  readRenewalHolds,
  withRenewalEvidence,
} from "../src/team/renewal-holds.ts";
import { start } from "./team-pause-fixture.ts";
import { postgres, postgresWithFaults } from "./team-postgres.ts";

const slot = {
  provider: "codex",
  account: "private-slot",
  service: false,
  inactive: false,
};
const slots = [slot, { ...slot, provider: "claude", account: "second" }];
const connected = {
  ...slot,
  status: "connected" as const,
  method: "loopback" as const,
  observedAt: 1,
};

test("the sampler gets no renewal evidence or journal transaction until the writer renews", async () => {
  let transactions = 0;
  const database = postgresWithFaults({
    loseCommit: () => {
      transactions += 1;
      return false;
    },
    beforeRollbackReply: () => {
      transactions += 1;
    },
  });
  await Effect.runPromise(
    Effect.gen(function* suspended() {
      const { runtime, scheduler, elapsed } = yield* start();
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE pool_account_audit(
        pool text,account text,id uuid,operation text,outcome text,phase text,
        claim_digest text, reconciled_at timestamptz,
    started_at timestamptz NOT NULL DEFAULT clock_timestamp())`;
      // Count fence entry as well as COMMIT and ROLLBACK. A reader which
      // waits for renewal and then times out would also return null.
      assert.ok(runtime.waitForConfirmation);
      let checks = 0;
      const token = withConfirmation(runtime.token, {
        fresh: runtime.fresh,
        wait: Effect.sync(() => {
          checks += 1;
        }).pipe(Effect.andThen(runtime.waitForConfirmation)),
        fault: runtime.fault,
      });
      const read = readRenewalHolds(
        { token, slots, key: randomUUID() },
        runtime.fresh
      );
      const before = transactions;
      assert.deepEqual(yield* read, []);
      assert.equal(transactions, before + 1);
      const confirmed = checks;
      assert.ok(confirmed > 0);
      yield* elapsed.adjust(10_000);
      assert.equal(runtime.fresh(), false);
      assert.equal(yield* read, null);
      assert.equal(checks, confirmed);
      assert.equal(transactions, before + 1);
      yield* scheduler.adjust(5000);
      yield* waitFor("same generation renewed", runtime.fresh);
      assert.deepEqual(yield* read, []);
      assert.ok(checks > confirmed);
      assert.equal(transactions, before + 2);
    }).pipe(Effect.scoped, Effect.provide(database))
  );
});

test("only an unreconciled uncertain refresh produces a stable, generation-independent alias", async () => {
  await Effect.runPromise(
    Effect.gen(function* journal() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      const pool = randomUUID();
      const key = randomUUID();
      const id = randomUUID();
      const token = yield* acquire(pool, randomUUID(), 60_000);
      const input = { token, slots, key };
      const read = readRenewalHolds(input, () => true);
      assert.equal(yield* read, null);
      yield* sql`CREATE TABLE pool_account_audit(
    pool text,account text,id uuid,operation text,outcome text,phase text,
    claim_digest text, reconciled_at timestamptz,
    started_at timestamptz NOT NULL DEFAULT clock_timestamp())`;
      yield* sql`INSERT INTO pool_account_audit(pool,account,id,operation,outcome,phase,claim_digest,reconciled_at) VALUES
    (${pool},${slot.account},${id},'refresh',NULL,'claimed','present',NULL),
    (${pool},'second',gen_random_uuid(),'account.sign_in','uncertain','pending',NULL,NULL),
    (${pool},'second',gen_random_uuid(),'refresh','applied','pending',NULL,NULL),
    (${pool},'second',gen_random_uuid(),'refresh','uncertain','claimed',NULL,now()),
    ('other','second',gen_random_uuid(),'refresh','uncertain','claimed',NULL,NULL)`;
      assert.deepEqual(yield* read, [{ slot: 0, kind: "renewing" }]);
      // Longer than any renewal can take, it explains nothing any more.
      yield* sql`UPDATE pool_account_audit SET started_at=now()-interval '101 minutes' WHERE id=${id}`;
      assert.deepEqual(yield* read, []);
      yield* sql`UPDATE pool_account_audit SET outcome='uncertain' WHERE id=${id}`;
      const first = yield* read;
      assert.ok(first);
      assert.equal(first.length, 1);
      assert.equal(first[0]?.slot, 0);
      assert.match(first[0]?.occurrence ?? "", /^[0-9a-f]{64}$/u);
      for (const text of [pool, slot.account, id, key, "present"]) {
        assert.ok(!JSON.stringify(first).includes(text));
      }
      assert.equal(yield* readRenewalHolds(input, () => false), null);
      let fresh = true;
      assert.equal(
        yield* readRenewalHolds(input, () => {
          const wasFresh = fresh;
          fresh = false;
          return wasFresh;
        }),
        null
      );
      yield* release(token);
      const next = yield* acquire(pool, randomUUID(), 60_000);
      assert.equal(yield* read, null);
      const after = readRenewalHolds({ ...input, token: next }, () => true);
      assert.deepEqual(yield* after, first);
      yield* sql`UPDATE pool_account_audit SET reconciled_at=now() WHERE id=${id}`;
      assert.deepEqual(yield* after, []);
      yield* sql`INSERT INTO pool_account_audit(pool,account,id,operation,outcome,phase,claim_digest,reconciled_at) VALUES
    (${pool},${slot.account},gen_random_uuid(),'refresh','uncertain','pending',NULL,NULL),
    (${pool},'second',gen_random_uuid(),'refresh','uncertain','claimed','present',NULL)`;
      const repeated = yield* after;
      assert.ok(repeated);
      assert.deepEqual(
        repeated.map((h) => h.slot).toSorted((a, b) => a - b),
        [0, 1]
      );
      assert.equal(
        new Set([...first, ...repeated].map((h) => h.occurrence)).size,
        3
      );
    }).pipe(Effect.provide(postgres))
  );
});

test("a healthy proxy snapshot cannot supply its own hold or survive a missing writer reply", async () => {
  const occurrence = "a".repeat(64);
  const extra = {
    ...connected,
    hold: { kind: "needs_reconciliation", occurrence },
  };
  const read = async (answer: Parameters<typeof withRenewalEvidence>[2]) =>
    await Effect.runPromise(withRenewalEvidence(slots, [extra], answer));
  const ordinary = await read(Effect.succeed([]));
  assert.equal(ordinary[0]?.status, "connected");
  assert.ok(!JSON.stringify(ordinary).includes(occurrence));
  const replies = [
    null,
    [{ slot: 3, occurrence }],
    [
      { slot: 0, occurrence },
      { slot: 0, occurrence },
    ],
  ];
  for (const rows of await Promise.all(
    replies.map(async (reply) => await read(Effect.succeed(reply)))
  )) {
    assert.equal(rows[0]?.status, "unavailable");
    assert.ok(!JSON.stringify(rows).includes(occurrence));
  }
  const held = await read(Effect.succeed([{ slot: 0, occurrence }]));
  assert.equal(held[0]?.status, "unavailable");
  assert.ok(JSON.stringify(held).includes(occurrence));
});

const underWay = async (status: "connected" | "unavailable") => {
  const [row] = await Effect.runPromise(
    withRenewalEvidence(
      slots,
      [{ ...connected, status }],
      Effect.succeed([{ slot: 0, kind: "renewing" }])
    )
  );
  return row;
};

test("a renewal under way explains an account that cannot be read, and changes no other", async () => {
  const serving = await underWay("connected");
  assert.equal(serving?.status, "connected");
  assert.equal(serving?.observedAt, connected.observedAt);
  assert.doesNotMatch(JSON.stringify(serving), /unconfirmed|hold/u);
  const { observedAt: _at, ...waiting } =
    (await underWay("unavailable")) ?? assert.fail("no row");
  assert.deepEqual(waiting, {
    account: connected.account,
    provider: connected.provider,
    status: "unavailable",
    method: "unavailable",
    unavailableReason: "writer_unconfirmed",
  });
});
