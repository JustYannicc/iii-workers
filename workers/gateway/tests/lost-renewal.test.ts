// A renewal that is lost while its writer runs on: the journal says so at once,
// the sampler gets a hold it can raise the alarm for, and the administrator's
// status tells it from one whose sign-in still waits for the secret store.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { test } from "vitest";

import { journalState } from "../src/team/managed-sign-in-status.ts";
import { readRenewalHolds } from "../src/team/renewal-holds.ts";
import { account, arrange, run } from "./proxy-drain-fixture.ts";

const applied = Effect.succeed("applied" as const);
const digest = "a".repeat(64);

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
      // Another claim's digest closes nothing.
      yield* audit.forsake(account, "b".repeat(64));
      assert.deepEqual([yield* status, yield* holds], ["pending", []]);
      const during: unknown[] = [];
      const store = Effect.gen(function* storing() {
        yield* audit.forsake(account, digest);
        during.push(yield* status, yield* holds);
        return "applied" as const;
      }).pipe(Effect.orDie);
      yield* audit.perform(account, "refresh", store, {
        step: "commit",
        digest,
        fingerprint: (id) => `pool-v1.commit.${id}`,
      });
      assert.deepEqual(during, ["storing", []]);
      assert.equal(yield* status, "absent");

      yield* claim;
      yield* audit.forsake(account, digest);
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
