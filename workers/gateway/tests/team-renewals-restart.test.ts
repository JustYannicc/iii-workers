// The proxy forgets which accounts it lost when it restarts. The writer's report
// goes on naming them, from the journal, until they are repaired or signed out.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import {
  acquire,
  createLeaseTable,
  release,
} from "iii-effect-adapters/generation";
import { test } from "vitest";

import type { RenewalTrouble } from "../src/proxy/renewal-trouble.ts";
import { reportedRenewals } from "../src/team/renewal-holds.ts";
import { WriterSignals } from "../src/team/writer-signals.ts";
import type { WriterRecorder } from "../src/team/writer-signals.ts";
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
import { collectSignals } from "./writer-signals.ts";

const slot = {
  account: "one",
  provider: "codex",
  service: false,
  inactive: false,
};

test("a restarted pool goes on reporting the account it lost", async () => {
  await Effect.runPromise(
    Effect.gen(function* restart() {
      const config = { ...configFor(yield* directory), slots: [slot] };
      const vault = yield* vaultFixture;
      const proxy = { provider: slot.provider, renewals: "v1" };
      yield* proxySocket(config, proxy);
      const sql = yield* SqlClient.SqlClient;
      const reports: Parameters<NonNullable<WriterRecorder["renewals"]>>[0][] =
        [];
      const recorder = {
        ...collectSignals().signals,
        renewals: (accounts: (typeof reports)[number]) => {
          reports.push(accounts);
        },
      };
      const start = (generation: number) =>
        owner({ ...config, owner: randomUUID() }, vault, generation).pipe(
          Effect.provideService(WriterSignals, recorder)
        );
      const first = yield* start(1);
      yield* waitFor("the first report", () => reports.length > 0);
      assert.deepEqual(reports, [[]]);
      const claim = { expected: vault.current(), value: envelope() };
      assert.equal(yield* post(config, claim, "claim"), 200);
      // The whole pool ends with the claim open, and the proxy with what it knew.
      yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp() WHERE pool=${config.pool}`;
      yield* first.scheduler.adjust(config.ttlMs);
      first.service.interruptUnsafe();
      yield* first.stopped;

      reports.length = 0;
      const second = yield* start(2);
      yield* waitFor("the report after the restart", () => reports.length > 0);
      const [row] = yield* sql<{
        since: number;
      }>`SELECT floor(extract(epoch FROM started_at)*1000)::float8 AS since
        FROM pool_account_audit WHERE outcome='uncertain' AND reconciled_at IS NULL`;
      assert.deepEqual(reports, [
        [
          {
            position: 1,
            provider: "codex",
            reason: "unconfirmed",
            until: row?.since,
          },
        ],
      ]);
      second.service.interruptUnsafe();
      yield* second.stopped;
    }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
  );
});

test("the report joins what the proxy says with what the journal holds", async () => {
  await Effect.runPromise(
    Effect.gen(function* join() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      const pool = randomUUID();
      const token = yield* acquire(pool, randomUUID(), 60_000);
      const names = ["one", "two", "three", "four"];
      const slots = names.map((account) => ({ ...slot, account }));
      const read = (troubles?: readonly RenewalTrouble[], fresh = true) =>
        reportedRenewals({ token, slots }, () => fresh, troubles);
      // Without a journal nobody can say who is out.
      assert.equal(yield* read([]), null);
      yield* sql`CREATE TABLE pool_account_audit(
    pool text,account text,id uuid DEFAULT gen_random_uuid(),operation text,outcome text,phase text,
    reconciled_at timestamptz, started_at timestamptz NOT NULL DEFAULT to_timestamp(5))`;
      assert.deepEqual(yield* read([]), []);
      yield* sql`INSERT INTO pool_account_audit(pool,account,operation,outcome,phase,started_at) VALUES
    (${pool},'one','refresh','uncertain','claimed',to_timestamp(5)),
    (${pool},'two','refresh','uncertain','pending',to_timestamp(6)),
    (${pool},'three','refresh',NULL,'claimed',now()),
    (${pool},'four','refresh','uncertain','claimed',to_timestamp(7))`;
      const late = {
        position: 1,
        provider: "codex",
        reason: "provider_busy",
        until: 9,
      } as const;
      const lost = { ...late, position: 2, reason: "lost" } as const;
      const out = { provider: "codex", reason: "unconfirmed" } as const;
      // The journal corrects "late". The proxy knows better why one is lost.
      assert.deepEqual(yield* read([late, lost, { ...late, position: 3 }]), [
        lost,
        { ...late, position: 3 },
        { ...out, position: 1, until: 5000 },
        { ...out, position: 4, until: 7000 },
      ]);
      // An older proxy lists nothing, so the whole list is unknown.
      assert.equal(yield* read(), undefined);
      assert.equal(yield* read([], false), null);
      // Signed out on purpose, and repaired.
      yield* sql`INSERT INTO pool_account_audit(pool,account,operation,outcome,phase) VALUES
    (${pool},'one','account.retire',NULL,'disconnecting'),
    (${pool},'two','account.retire','applied','disconnected')`;
      yield* sql`UPDATE pool_account_audit SET reconciled_at=now() WHERE account='four'`;
      assert.deepEqual(yield* read([]), []);
      yield* release(token);
      assert.equal(yield* read([]), null);
    }).pipe(Effect.provide(postgres))
  );
});
