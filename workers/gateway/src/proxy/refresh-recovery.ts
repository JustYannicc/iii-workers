// The journal holds evidence of the intended replacement, never its contents.
// Only the original proxy can perform the exchange and submit the commit.
import { createHmac, timingSafeEqual } from "node:crypto";

import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { fenced } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";

import { signInProvider } from "../pool-sign-in.ts";
import type { TeamConfig } from "../team/config.ts";
import { requireReadCommitted } from "./account-audit.ts";
import { journalTable, lockSlot } from "./account-drain.ts";
import type { Drain } from "./account-drain.ts";
import { checkGrant } from "./grant-check.ts";
import { denied, isEnvelope, readRecord } from "./vault-records.ts";

interface Intent {
  readonly id: string;
  readonly account: string;
  readonly generation: string;
  readonly tag: string;
}

const prefix = "pool-v1.commit.";

export const refreshCommits = (
  token: Generation,
  config: TeamConfig,
  drain: Drain,
  matchesSlots: (signal: AbortSignal) => Promise<boolean>
) => {
  // Each replacement has a new proxy key. Use a separate domain of the
  // stable routing key so only a writer of the same pool can verify a tag.
  const key = createHmac(
    "sha256",
    Buffer.from(Redacted.value(config.routing), "hex")
  )
    .update("pool-v1.commit")
    .digest();
  const providers = new Map(
    config.slots
      .filter(
        (slot) =>
          !slot.service &&
          !slot.inactive &&
          signInProvider(slot.provider) !== undefined
      )
      .map((slot) => [slot.account, slot.provider])
  );
  const fingerprint = (
    account: string,
    generation: string,
    id: string,
    value: string
  ) =>
    prefix +
    createHmac("sha256", key)
      .update(
        JSON.stringify([
          "pool-v1",
          "commit",
          token.pool,
          providers.get(account),
          account,
          id,
          generation,
          value,
        ])
      )
      .digest("hex");
  const prepare = (account: string, value: string) =>
    providers.has(account)
      ? (id: string) =>
          fingerprint(account, String(token.generation), id, value)
      : undefined;

  const candidates = fenced(
    token,
    Effect.gen(function* priorCommits() {
      yield* requireReadCommitted;
      const sql = yield* SqlClient.SqlClient;
      const { table, regclass } = yield* journalTable("reserve");
      return yield* sql<Intent>`SELECT id,account,generation::text,claim_digest AS tag
      FROM ${table} WHERE pool=${token.pool} AND generation > 0 AND generation < ${token.generation}
      AND operation='refresh' AND phase IN ('claimed','pending')
      AND outcome='uncertain' AND reconciled_at IS NULL
      AND claim_digest LIKE ${`${prefix}%`} AND NOT pg_catalog.row_security_active(${regclass})`;
    })
  );

  // The vault read stays outside both transactions. Recheck ownership, grant
  // exclusions and the exact unresolved intent before removing its hold.
  const eligible = (row: Intent, confirm: boolean) =>
    fenced(
      token,
      Effect.gen(function* checkIntent() {
        yield* requireReadCommitted;
        if ((yield* lockSlot(token, row.account, drain)) !== 0) {
          return yield* Effect.fail(denied());
        }
        const sql = yield* SqlClient.SqlClient;
        const { table, regclass } = yield* journalTable("reserve");
        yield* checkGrant(token.pool, row.account, drain);
        const match = sql`j.id=${row.id} AND j.pool=${token.pool} AND j.account=${row.account}
        AND j.generation=${row.generation}::bigint AND j.operation='refresh'
        AND j.phase IN ('claimed','pending') AND j.outcome='uncertain' AND j.reconciled_at IS NULL
        AND j.claim_digest=${row.tag} AND NOT pg_catalog.row_security_active(${regclass})
        AND NOT EXISTS (SELECT 1 FROM ${table} held
          WHERE held.pool=j.pool AND held.account=j.account
          AND held.phase IN ('disconnecting','disconnected'))
        AND NOT EXISTS (SELECT 1 FROM ${table} newer
          WHERE newer.pool=j.pool AND newer.account=j.account AND newer.id<>j.id
          AND (newer.generation>j.generation OR
            (newer.generation=j.generation AND newer.started_at>=j.started_at)))`;
        const result = yield* confirm
          ? sql`UPDATE ${table} j SET phase='pending',outcome='applied',
          resolved_at=clock_timestamp(),claim_digest=NULL WHERE ${match} RETURNING j.id`
          : sql`SELECT j.id FROM ${table} j WHERE ${match}`;
        if (result.length !== 1) {
          return yield* Effect.fail(denied());
        }
      })
    );

  const verify = (row: Intent) =>
    Effect.gen(function* confirmCommit() {
      if (
        !providers.has(row.account) ||
        !/^pool-v1\.commit\.[0-9a-f]{64}$/u.test(row.tag)
      ) {
        return;
      }
      yield* eligible(row, false);
      const raw = Redacted.value(
        yield* readRecord(
          {
            consumer: "pools",
            accounts: config.accounts,
            expectedBackend: config.expectedBackend,
            serviceAccounts: config.serviceAccounts,
            inactiveAccounts: config.inactiveAccounts,
          },
          row.account
        )
      );
      if (
        isEnvelope(raw) &&
        timingSafeEqual(
          Buffer.from(row.tag),
          Buffer.from(fingerprint(row.account, row.generation, row.id, raw))
        )
      ) {
        yield* eligible(row, true);
      }
    }).pipe(privateSql, Effect.ignore);

  const recover = Effect.gen(function* recoverRefreshes() {
    const rows = yield* candidates;
    if (
      rows.length > 0 &&
      (yield* Effect.tryPromise({ try: matchesSlots, catch: denied }))
    ) {
      yield* Effect.forEach(rows, verify, { concurrency: 4, discard: true });
    }
  }).pipe(privateSql, Effect.timeout(5000), Effect.ignore);
  return { prepare, recover };
};
