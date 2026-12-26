import { createHmac } from "node:crypto";

import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { fenced } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";

import { requireReadCommitted } from "../proxy/account-audit.ts";
import { journalTable } from "../proxy/account-drain.ts";
import type { Capability } from "../proxy/client.ts";
import { isGone } from "../proxy/renewal-trouble.ts";
import type { RenewalTrouble } from "../proxy/renewal-trouble.ts";
import type { QuotaInput } from "./scheduled-quota.ts";

const position = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const entry = Schema.Struct({
  slot: position,
  occurrence: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
});
// An administrator disconnect, from the moment its hold stops routing until
// a fresh sign-in supersedes it. It names no occurrence: it raises nothing.
// It never carries an occurrence, so a reader of renewal entries sees none.
const withdrawn = Schema.Struct({
  slot: position,
  kind: Schema.Literal("admin_disconnected"),
  occurrence: Schema.optionalKey(Schema.Never),
});
// A renewal still under way, which may wait for the secret store for long. It
// may keep an account from being read, and that is no reason for an alarm. A
// commit waits for 90 minutes, so a row open for longer explains nothing.
const underWayFor = "100 minutes";
const renewing = Schema.Struct({
  slot: position,
  kind: Schema.Literal("renewing"),
  occurrence: Schema.optionalKey(Schema.Never),
});
export const renewalHolds = Schema.Array(
  Schema.Union([entry, withdrawn, renewing])
);
type Entry = (typeof renewalHolds.Type)[number];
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
        open: boolean;
      }>`SELECT account,id::text AS id,outcome IS NULL AS open FROM ${table}
      WHERE pool=${token.pool} AND operation='refresh' AND phase IN ('claimed','pending')
      AND ((outcome IS NULL AND started_at > clock_timestamp() - ${underWayFor}::interval)
        OR (outcome='uncertain' AND reconciled_at IS NULL))`;
      const disconnects = yield* sql<{
        account: string;
      }>`SELECT DISTINCT account
      FROM ${table} WHERE pool=${token.pool} AND operation='account.retire'
      AND phase IN ('disconnecting','disconnected')`;
      const out = new Set(disconnects.map(({ account }) => account));
      const held = slots.flatMap((configured, index): Entry[] =>
        out.has(configured.account) &&
        !configured.service &&
        !configured.inactive &&
        subscription(configured.provider)
          ? [{ slot: index, kind: "admin_disconnected" }]
          : []
      );
      // A disconnect reconciles a renewal it supersedes. Should both still
      // show, the disconnect speaks for the slot: one entry per slot.
      const renewals = rows.flatMap(({ account, id, open }): Entry[] => {
        if (out.has(account)) {
          return [];
        }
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
        if (open) {
          return [{ slot, kind: "renewing" }];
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
      return [...renewals, ...held];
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

type Slots = Pick<QuotaInput, "token" | "slots">;

// Which accounts are out, and since when each takes nobody. One an
// administrator signed out is not among them.
const lostRenewals = ({ token, slots }: Slots) =>
  fenced(
    token,
    Effect.gen(function* inspectLost() {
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
        since: number;
      }>`SELECT account,floor(extract(epoch FROM started_at)*1000)::float8 AS since
      FROM ${table} lost WHERE pool=${token.pool} AND operation='refresh'
      AND phase IN ('claimed','pending') AND outcome='uncertain' AND reconciled_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM ${table} held
        WHERE held.pool=lost.pool AND held.account=lost.account
        AND held.operation='account.retire' AND held.phase IN ('disconnecting','disconnected'))`;
      const since = new Map(rows.map((row) => [row.account, row.since]));
      return slots.flatMap((slot, index): RenewalTrouble[] => {
        const until = since.get(slot.account);
        return until === undefined ||
          slot.service ||
          slot.inactive ||
          !subscription(slot.provider)
          ? []
          : [
              {
                position: index + 1,
                provider: slot.provider,
                reason: "unconfirmed",
                until,
              },
            ];
      });
    })
  );

/** What the operator's report says of the accounts that could not be renewed.
 * The proxy knows why, but forgets it when it restarts. The journal still
 * knows which of them are out. Undefined if the proxy didn't say, null while the
 * journal doesn't. Asked once with each scheduled inventory, never by a request. */
export const reportedRenewals = (
  writer: Slots,
  fresh: () => boolean,
  troubles: readonly RenewalTrouble[] | undefined
) =>
  troubles === undefined
    ? Effect.undefined
    : Effect.suspend(() =>
        fresh() ? lostRenewals(writer) : Effect.succeed(null)
      ).pipe(
        privateSql,
        Effect.timeout(700),
        Effect.map((lost) => {
          if (lost === null || !fresh()) {
            return null;
          }
          const told = new Set(
            troubles.filter(isGone).map((row) => row.position)
          );
          const out = lost.filter((row) => !told.has(row.position));
          const added = new Set(out.map((row) => row.position));
          return [
            ...troubles.filter((row) => !added.has(row.position)),
            ...out,
          ];
        }),
        Effect.orElseSucceed(() => null)
      );

type Timed = Capability & { readonly observedAt: number };
type Hold =
  | { readonly kind: "needs_reconciliation"; readonly occurrence: string }
  | { readonly kind: "admin_disconnected" };
type Evidence = Hold | { readonly kind: "renewing" };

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
    const holds = new Map<string, Evidence>();
    if (answer) {
      for (const item of answer) {
        const target = slots[item.slot];
        if (
          !target ||
          !subscription(target.provider) ||
          holds.has(target.account)
        ) {
          break;
        }
        holds.set(
          target.account,
          item.occurrence === undefined
            ? { kind: item.kind }
            : { kind: "needs_reconciliation", occurrence: item.occurrence }
        );
      }
    }
    const confirmed = answer !== null && holds.size === answer.length;
    return capabilities.map((row) => {
      if (!subscription(row.provider)) {
        return row;
      }
      const hold = holds.get(row.account);
      const underWay = hold?.kind === "renewing";
      if (
        confirmed &&
        (hold === undefined || (underWay && row.status !== "unavailable"))
      ) {
        return row;
      }
      return {
        ...row,
        status: "unavailable" as const,
        method: "unavailable" as const,
        observedAt,
        ...(confirmed && hold !== undefined && hold.kind !== "renewing"
          ? { hold }
          : { unavailableReason: "writer_unconfirmed" as const }),
      };
    });
  });
