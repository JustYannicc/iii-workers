// A renewal that is lost while its writer runs on: the journal says so at once,
// the sampler gets a hold it can raise the alarm for, and the administrator's
// status tells it from one whose sign-in still waits for the secret store.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { test } from "vitest";

import { RenewalRow } from "../src/proxy/account-audit.ts";
import type { RenewalRowId } from "../src/proxy/account-audit.ts";
import { journalState } from "../src/team/managed-sign-in-status.ts";
import { readRenewalHolds } from "../src/team/renewal-holds.ts";
import { account, arrange, run } from "./proxy-drain-fixture.ts";

const applied = Effect.succeed("applied" as const);
const underWay = [{ slot: 0, kind: "renewing" }];
const digest = "a".repeat(64);
const rowOf = Effect.gen(function* openRow() {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    id: string;
  }>`SELECT id::text AS id FROM pool_account_audit
    WHERE outcome IS NULL ORDER BY started_at DESC LIMIT 1`;
}).pipe(
  Effect.map(([row]) => [row ?? assert.fail("no open renewal")] as const)
);
const fingerprint = (id: string) => `pool-v1.commit.${id}`;

test("a lost claim is uncertain at once, a waiting write is not", async () => {
  await run(
    Effect.gen(function* lost() {
      const { audit, token } = yield* arrange(false);
      const status = journalState(token, account);
      const holds = readRenewalHolds(
        {
          token,
          slots: [
            { account, provider: "codex", service: false, inactive: false },
          ],
          key: "key",
        },
        () => true
      );
      const claim = audit.perform(account, "refresh", applied, {
        step: "claim",
        digest,
      });
      yield* claim;
      assert.equal(yield* status, "pending");
      // Another renewal's row closes nothing.
      yield* audit.forsake(randomUUID());
      assert.deepEqual([yield* status, yield* holds], ["pending", underWay]);
      const during: unknown[] = [];
      const store = Effect.gen(function* storing() {
        during.push(yield* status, yield* holds);
        return "applied" as const;
      }).pipe(Effect.orDie);
      yield* audit.perform(account, "refresh", store, {
        step: "commit",
        digest,
        fingerprint,
      });
      assert.deepEqual(during, ["storing", underWay]);
      assert.equal(yield* status, "absent");

      yield* claim;
      const [second] = yield* rowOf;
      yield* audit.forsake(second.id);
      assert.equal(yield* status, "uncertain");
      const [hold, ...more] = (yield* holds) ?? [];
      assert.deepEqual(more, []);
      assert.match(hold?.occurrence ?? "", /^[a-f0-9]{64}$/u);
      yield* Effect.flip(
        audit.perform(account, "refresh", applied, { step: "commit", digest })
      );
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`SELECT phase,outcome FROM pool_account_audit ORDER BY started_at`,
        [
          { phase: "pending", outcome: "applied" },
          { phase: "claimed", outcome: "uncertain" },
        ]
      );
    })
  );
});

test.each(["swap", "outcome"])(
  "a commit whose %s nobody can tell keeps what the next writer knows it by",
  async (unknown) => {
    await run(
      Effect.gen(function* undecided() {
        const { audit, token } = yield* arrange(false);
        const sql = yield* SqlClient.SqlClient;
        yield* audit.perform(account, "refresh", applied, {
          step: "claim",
          digest,
        });
        if (unknown === "outcome") {
          // The write landed, and the database takes no outcome for it.
          yield* sql`ALTER TABLE pool_account_audit ADD CONSTRAINT refused CHECK(outcome <> 'applied')`;
        }
        yield* Effect.flip(
          audit.perform(
            account,
            "refresh",
            unknown === "swap" ? Effect.fail("lost") : applied,
            { step: "commit", digest, fingerprint }
          )
        );
        if (unknown === "outcome") {
          assert.equal(yield* journalState(token, account), "storing");
          const [{ id }] = yield* rowOf;
          yield* audit.forsake(id);
        }
        assert.equal(yield* journalState(token, account), "uncertain");
        assert.deepEqual(
          yield* sql`SELECT claim_digest = 'pool-v1.commit.' || id::text AS kept FROM pool_account_audit`,
          [{ kept: true }]
        );
      })
    );
  }
);

test("a claim whose outcome the journal cannot take is told, with the row it ran on", async () => {
  await run(
    Effect.gen(function* unrecorded() {
      const { audit, token } = yield* arrange(false);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`ALTER TABLE pool_account_audit ADD CONSTRAINT refused CHECK(phase <> 'claimed')`;
      const row: RenewalRowId = { id: undefined };
      yield* Effect.flip(
        audit
          .perform(account, "refresh", applied, { step: "claim", digest })
          .pipe(Effect.provideService(RenewalRow, row))
      );
      assert.equal(yield* journalState(token, account), "pending");
      yield* audit.forsake(row.id ?? assert.fail("no row"));
      assert.equal(yield* journalState(token, account), "uncertain");
    })
  );
});
