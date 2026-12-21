import { createHmac } from "node:crypto";

import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { fenced } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";

import { requireReadCommitted } from "../proxy/account-audit.ts";
import { journalTable } from "../proxy/account-drain.ts";
import type { Capability } from "../proxy/client.ts";
import type { QuotaInput } from "./scheduled-quota.ts";

const entry = Schema.Struct({
  slot: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  occurrence: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
});
export const renewalHolds = Schema.Array(entry);
export type RenewalHolds = typeof renewalHolds.Type | null;

const subscription = (provider: string) =>
  provider === "codex" || provider === "claude";

type Writer = Pick<QuotaInput, "token" | "slots" | "key">;

const inspect = ({ token, slots, key }: Writer) =>
  fenced(
    token,
    Effect.gen(function* inspectRefreshes() {
      yield* requireReadCommitted;
      const sql = yield* SqlClient.SqlClient;
      const { table, regclass } = yield* journalTable("lease");
      const [guard] = yield* sql<{ visible: boolean }>`SELECT
      NOT pg_catalog.row_security_active(${regclass}) AS visible`;
      if (guard?.visible !== true) {
        return null;
      }
      const rows = yield* sql<{
        account: string;
        id: string;
      }>`SELECT account,id::text AS id FROM ${table}
      WHERE pool=${token.pool} AND operation='refresh' AND phase IN ('claimed','pending')
      AND outcome='uncertain' AND reconciled_at IS NULL`;
      return rows.flatMap(({ account, id }) => {
        const slot = slots.findIndex((s) => s.account === account);
        const configured = slots[slot];
        if (
          !configured ||
          configured.service ||
          configured.inactive ||
          !subscription(configured.provider)
        ) {
          return [];
        }
        const occurrence = createHmac("sha256", key)
          .update(
            JSON.stringify([
              "pool-renewal-hold-v1",
              token.pool,
              configured.provider,
              account,
              id,
            ])
          )
          .digest("hex");
        return [{ slot, occurrence }];
      });
    })
  );

// Only the writer can inspect the journal. A new process or generation
// keeps the same occurrence, even when the proxy key changes.
export const readRenewalHolds = (writer: Writer, fresh: () => boolean) =>
  Effect.suspend(() => (fresh() ? inspect(writer) : Effect.succeed(null))).pipe(
    privateSql,
    Effect.timeout(700),
    Effect.map((rows) => (fresh() ? rows : null)),
    Effect.orElseSucceed(() => null)
  );

type Timed = Capability & { readonly observedAt: number };

// Ask after the snapshot. Its last healthy observation can predate a
// quarantine. A missing answer gives neither permission nor a diagnosis.
export const withRenewalEvidence = (
  slots: QuotaInput["slots"],
  rows: readonly Timed[],
  read: Effect.Effect<RenewalHolds>
) =>
  Effect.gen(function* applyHolds() {
    // The proxy validates required fields but can also send extra ones.
    // Only the writer may supply hold evidence.
    const capabilities = rows.map(
      ({ account, provider, method, status, observedAt }) => ({
        account,
        provider,
        method,
        status,
        observedAt,
      })
    );
    if (!capabilities.some((row) => subscription(row.provider))) {
      return capabilities;
    }
    const observedAt = yield* Clock.currentTimeMillis;
    const answer = yield* read;
    const holds = new Map<string, string>();
    if (answer) {
      for (const { slot, occurrence } of answer) {
        const target = slots[slot];
        if (
          !target ||
          !subscription(target.provider) ||
          holds.has(target.account)
        ) {
          break;
        }
        holds.set(target.account, occurrence);
      }
    }
    const confirmed = answer !== null && holds.size === answer.length;
    return capabilities.map((row) => {
      if (!subscription(row.provider)) {
        return row;
      }
      const occurrence = holds.get(row.account);
      if (confirmed && occurrence === undefined) {
        return row;
      }
      return {
        ...row,
        status: "unavailable" as const,
        method: "unavailable" as const,
        observedAt,
        ...(confirmed && occurrence !== undefined
          ? { hold: { kind: "needs_reconciliation" as const, occurrence } }
          : { unavailableReason: "writer_unconfirmed" as const }),
      };
    });
  });
