import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";

import { Deferred, Effect, Exit, Fiber, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { test } from "vitest";
import { migrateGrantStore } from "watch/grants";

import { owner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import { proxySocket } from "./team-takeover.ts";
import {
  configFor,
  directory,
  envelope,
  post,
  vaultFixture,
} from "./team-vault-fixture.ts";

const renewal = Effect.gen(function* renew() {
  const config = {
    ...configFor(yield* directory),
    slots: [
      { account: "one", provider: "codex", service: false, inactive: false },
    ],
  };
  const vault = yield* vaultFixture;
  const proxy = yield* proxySocket(config);
  const sql = yield* SqlClient.SqlClient;
  const first = yield* owner(config, vault, 1);
  const claim = { expected: vault.current(), value: envelope() };
  const commit = { expected: claim.value, value: envelope() };
  assert.equal(yield* post(config, claim, "claim"), 200);
  assert.equal(
    yield* post(
      config,
      { expected: claim.value, value: claim.value },
      "commit"
    ),
    403
  );
  // The write lands and its reply is lost. A writer that lives on finds it by
  // itself, so this one loses its lease before it looks.
  vault.loseNextReply();
  const writing = yield* Effect.forkChild(
    Effect.exit(post(config, commit, "commit"))
  );
  while (vault.current() !== commit.value) {
    yield* Effect.sleep(5);
  }
  yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp() WHERE pool=${config.pool}`;
  yield* first.scheduler.adjust(config.ttlMs);
  // Its end may cut the connection before any answer.
  assert.notDeepEqual(yield* Fiber.join(writing), Exit.succeed(200));
  first.service.interruptUnsafe();
  yield* first.stopped;
  const next = {
    ...config,
    owner: randomUUID(),
    credentials: Redacted.make(randomBytes(32).toString("hex")),
  };
  return { next, vault, proxy, sql, claim, commit };
});

test("a replacement writer confirms a lost refresh reply from the exact vault record without writing again", async () => {
  await Effect.runPromise(
    Effect.gen(function* confirm() {
      const { next, vault, sql, commit } = yield* renewal;
      const second = yield* owner(next, vault, 2);
      assert.equal(yield* post(next), 200);
      assert.equal(yield* post(next, commit, "commit"), 403);
      assert.equal(vault.swaps(), 2);
      assert.deepEqual(
        yield* sql`SELECT generation::text,phase,outcome,claim_digest IS NULL AS cleared FROM pool_account_audit`,
        [
          {
            generation: "1",
            phase: "pending",
            outcome: "applied",
            cleared: true,
          },
        ]
      );
      second.service.interruptUnsafe();
      yield* second.stopped;
    }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
  );
});

test("the journal binds the exact sealed replacement before the vault swap, including a crash before resolution", async () => {
  await Effect.runPromise(
    Effect.gen(function* crash() {
      const config = {
        ...configFor(yield* directory),
        slots: [
          {
            account: "one",
            provider: "claude",
            service: false,
            inactive: false,
          },
        ],
      };
      const vault = yield* vaultFixture;
      yield* proxySocket(config);
      const sql = yield* SqlClient.SqlClient;
      const first = yield* owner(config, vault, 1);
      const claim = { expected: vault.current(), value: envelope() };
      const commit = { expected: claim.value, value: envelope() };
      assert.equal(yield* post(config, claim, "claim"), 200);
      vault.pause();
      vault.loseNextReply();
      const writing = yield* Effect.forkChild(
        Effect.exit(post(config, commit, "commit"))
      );
      yield* Deferred.await(vault.entered);
      const [row] = yield* sql<{
        id: string;
        claim_digest: string;
      }>`SELECT id,claim_digest FROM pool_account_audit
      WHERE phase='pending' AND outcome IS NULL AND operation='refresh'`;
      assert.ok(row);
      const key = createHmac(
        "sha256",
        Buffer.from(Redacted.value(config.routing), "hex")
      )
        .update("pool-v1.commit")
        .digest();
      const tag = createHmac("sha256", key)
        .update(
          JSON.stringify([
            "pool-v1",
            "commit",
            config.pool,
            "claude",
            "one",
            row.id,
            "1",
            commit.value,
          ])
        )
        .digest("hex");
      assert.ok(row.claim_digest === `pool-v1.commit.${tag}`);
      assert.ok(vault.current() === claim.value);
      // Lose the lease after dispatch. The swap lands but the first writer
      // can no longer record its outcome, even if it is still running.
      yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp() WHERE pool=${config.pool}`;
      yield* Deferred.succeed(vault.resume, undefined);
      while (vault.current() !== commit.value) {
        yield* Effect.sleep(5);
      }
      yield* first.scheduler.adjust(config.ttlMs);
      assert.notDeepEqual(yield* Fiber.join(writing), Exit.succeed(200));
      assert.ok(vault.current() === commit.value);
      first.service.interruptUnsafe();
      yield* first.stopped;
      assert.deepEqual(
        yield* sql`SELECT phase,outcome FROM pool_account_audit`,
        [{ phase: "pending", outcome: null }]
      );
      const next = { ...config, owner: randomUUID() };
      const second = yield* owner(next, vault, 2);
      assert.equal(yield* post(next), 200);
      assert.equal(vault.swaps(), 2);
      assert.deepEqual(yield* sql`SELECT outcome FROM pool_account_audit`, [
        { outcome: "applied" },
      ]);
      assert.ok(!JSON.stringify(vault.events).includes(tag));
      second.service.interruptUnsafe();
      yield* second.stopped;
    }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
  );
});

test.each([
  "different record",
  "empty marker",
  "claim only",
  "empty",
  "wrong operation",
  "different provider",
  "legacy",
  "malformed",
  "superseded",
  "other backend",
  "mismatched slots",
])("a lost reply stays withheld with %s", async (fault) => {
  await Effect.runPromise(
    Effect.gen(function* withheld() {
      const { next, vault, proxy, sql, claim } = yield* renewal;
      switch (fault) {
        case "empty marker": {
          vault.replaceRecord(
            `pool-v1.empty.${randomBytes(32).toString("hex")}`
          );
          break;
        }
        case "different record": {
          vault.replaceRecord(envelope());
          break;
        }
        case "claim only": {
          vault.replaceRecord(claim.value);
          break;
        }
        case "empty": {
          vault.replaceRecord("empty");
          break;
        }
        case "wrong operation": {
          yield* sql`UPDATE pool_account_audit SET id=${randomUUID()}`;
          break;
        }
        case "different provider": {
          next.slots = [
            {
              account: "one",
              provider: "claude",
              service: false,
              inactive: false,
            },
          ];
          next.proxySocket = `${yield* directory}/proxy`;
          yield* proxySocket(next);
          break;
        }
        case "legacy": {
          yield* sql`UPDATE pool_account_audit SET claim_digest=right(claim_digest,64)`;
          break;
        }
        case "malformed": {
          yield* sql`UPDATE pool_account_audit SET claim_digest=claim_digest || 'x'`;
          break;
        }
        case "superseded": {
          yield* sql`INSERT INTO pool_account_audit(id,pool,generation,account,operation,outcome,resolved_at)
          VALUES(${randomUUID()},${next.pool},2,'one','account.sign_in','applied',clock_timestamp())`;
          break;
        }
        case "other backend": {
          vault.driftOnce();
          break;
        }
        case "mismatched slots": {
          proxy.mismatch();
          break;
        }
        default: {
          assert.fail("unexpected case");
        }
      }
      const second = yield* owner(next, vault, 2);
      assert.equal(yield* post(next), 403);
      assert.equal(vault.swaps(), 2);
      assert.deepEqual(
        yield* sql`SELECT outcome,reconciled_at FROM pool_account_audit WHERE operation='refresh'`,
        [{ outcome: "uncertain", reconciled_at: null }]
      );
      second.service.interruptUnsafe();
      yield* second.stopped;
    }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
  );
});

test.each(["operator reconciliation", "new grant hold"])(
  "recheck %s after reading the vault",
  async (change) => {
    await Effect.runPromise(
      Effect.gen(function* changed() {
        yield* migrateGrantStore;
        const { next, vault, sql } = yield* renewal;
        vault.pauseBeforeSwap();
        const starting = yield* Effect.forkChild(owner(next, vault, 2));
        yield* Deferred.await(vault.entered);
        yield* change === "operator reconciliation"
          ? sql`UPDATE pool_account_audit SET reconciled_at=clock_timestamp()`
          : sql`INSERT INTO watch_grant_attempts (attempt_id,pool,generation,account_id,grant_id,
            provider,state,created_at,updated_at,drain_deadline,before_state,expected_state)
            VALUES (${randomUUID()},${next.pool},2,'one',${randomUUID()},'codex','started',0,0,
              clock_timestamp()+interval '1 minute',
              '{"remainingGrantCount":1,"windows":[]}', '{"remainingGrantCount":0,"windows":[]}')`;
        yield* Deferred.succeed(vault.resume, undefined);
        const second = yield* Fiber.join(starting);
        assert.deepEqual(
          yield* sql`SELECT outcome,reconciled_at IS NOT NULL AS reconciled FROM pool_account_audit`,
          [
            {
              outcome: "uncertain",
              reconciled: change === "operator reconciliation",
            },
          ]
        );
        assert.equal(vault.swaps(), 2);
        second.service.interruptUnsafe();
        yield* second.stopped;
      }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
    );
  }
);

test.each(["before", "during"])(
  "a disconnect %s commit readback keeps a lost renewal excluded",
  async (when) => {
    await Effect.runPromise(
      Effect.gen(function* disconnect() {
        const { next, vault, sql } = yield* renewal;
        // Even if the database clock moved backwards, a deliberate hold wins
        // over an exact match to the last sealed replacement.
        // As a disconnect takes a hold: the slot's one open row, after
        // reconciling the renewal's own in the same transaction. That
        // reconciliation already makes recovery ineligible; the explicit
        // hold check in eligible() is the second guard, for a hold that
        // arrives while the readback is outstanding.
        const hold = sql.withTransaction(
          sql`UPDATE pool_account_audit SET outcome='uncertain',
    resolved_at=COALESCE(resolved_at,clock_timestamp()),reconciled_at=clock_timestamp()
    WHERE pool=${next.pool} AND account='one'
    AND (outcome IS NULL OR (outcome='uncertain' AND reconciled_at IS NULL))`.pipe(
            Effect.andThen(
              sql`INSERT INTO pool_account_audit(id,pool,generation,account,operation,phase,started_at,disconnect_actor)
    VALUES (${randomUUID()},${next.pool},1,'one','account.retire','disconnecting',clock_timestamp()-interval '1 day',${randomUUID()})`
            )
          )
        );
        if (when === "before") {
          yield* hold;
        } else {
          vault.pauseBeforeSwap();
        }
        if (when === "during") {
          yield* Effect.forkChild(
            Deferred.await(vault.entered).pipe(
              Effect.andThen(hold),
              Effect.andThen(Deferred.succeed(vault.resume, undefined))
            )
          );
        }
        const second = yield* owner(next, vault, 2);
        assert.equal(yield* post(next), 403);
        assert.deepEqual(
          yield* sql`SELECT phase,outcome FROM pool_account_audit ORDER BY operation`,
          [
            { phase: "disconnecting", outcome: null },
            // The next writer had already recovered the open row, or not yet.
            {
              phase: when === "during" ? "claimed" : "pending",
              outcome: "uncertain",
            },
          ]
        );
        assert.equal(vault.swaps(), 2);
        second.service.interruptUnsafe();
        yield* second.stopped;
      }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
    );
  }
);
