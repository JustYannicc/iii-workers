import { Clock, Context, Effect, Exit, Schedule, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { LeaseLost } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { ask, question } from "iii-effect-adapters/questions";
import type { grantPhases } from "watch/grants";

import type { liveHolds } from "../routing/drain.ts";
import { AccountBlocked } from "./account-blocked.ts";

export class DrainTimeout extends Schema.TaggedError<DrainTimeout>()(
  "DrainTimeout",
  {}
) {}

export const RefreshDrain = Context.Reference<{
  readonly reserved: Effect.Effect<void, DrainTimeout>;
  readonly timedOut: () => void;
  readonly stopping?: () => boolean;
} | null>("gateway/RefreshDrain", { defaultValue: () => null });

const blocked = Effect.fail(new AccountBlocked());

export type LiveHolds = typeof liveHolds;

export interface Drain {
  readonly onAbandonFailure?: () => void;
  readonly accounts: readonly string[];
  readonly liveHolds: LiveHolds;
  readonly grantPhases?: typeof grantPhases | undefined;
  readonly drainMs: number;
}

export const lockSlot = (token: Generation, account: string, drain: Drain) =>
  Effect.gen(function* lockRoute() {
    if (
      !drain.accounts.includes(account) ||
      !Number.isSafeInteger(drain.drainMs) ||
      drain.drainMs < 1 ||
      // A slot drain must finish in under two minutes.
      drain.drainMs >= 120_000
    ) {
      return yield* blocked;
    }
    // Keep transaction conflicts intact for the fenced retry.
    const count = yield* drain
      .liveHolds(token, account)
      .pipe(Effect.catchTag("RoutingError", () => blocked));
    if (!Number.isSafeInteger(count) || count < 0) {
      return yield* blocked;
    }
    return count;
  });

// Standalone writers use the lease schema. Managed startup may create the
// journal before Routing creates its state, but a reservation cannot.
type JournalMode = "lease" | "bootstrap" | "route" | "reserve";

/** The journal's qualified name, in PostgreSQL's own quoting. */
export const journalPlace = (mode: JournalMode) =>
  question(
    (sql) => {
      const anchor =
        mode === "lease" || mode === "bootstrap"
          ? "pool_leases"
          : "gateway_route_state";
      return sql`SELECT
      pg_catalog.quote_ident(n.nspname) || '.pool_account_audit' AS qualified,
      CASE WHEN ${mode === "reserve"} THEN
        r.relnamespace = (SELECT relnamespace FROM pg_catalog.pg_class
          WHERE oid = pg_catalog.to_regclass('pool_account_audit'))
      WHEN ${mode === "bootstrap"} THEN
        pg_catalog.to_regclass('gateway_route_state') IS NULL OR
        r.relnamespace = (SELECT relnamespace FROM pg_catalog.pg_class
          WHERE oid = pg_catalog.to_regclass('gateway_route_state'))
      ELSE true END AS together
      FROM pg_catalog.pg_class r
      JOIN pg_catalog.pg_namespace n ON n.oid = r.relnamespace
      WHERE r.oid = pg_catalog.to_regclass(${anchor})`;
    },
    Schema.Struct({
      qualified: Schema.String,
      together: Schema.NullOr(Schema.Boolean),
    }),
    ([row]) =>
      row?.together === true ? Effect.succeed(row.qualified) : blocked
  );

/** The journal by that name. Never interpolate a request value here. */
export const journalNamed = (sql: SqlClient.SqlClient, qualified: string) => ({
  table: sql.literal(qualified),
  regclass: sql`pg_catalog.to_regclass(${qualified})`,
});

export const journalTable = (mode: JournalMode) =>
  Effect.gen(function* locateJournal() {
    const sql = yield* SqlClient.SqlClient;
    return journalNamed(sql, yield* ask(journalPlace(mode)));
  });

const move = (
  token: Generation,
  id: string,
  phase: "pending" | "abandoned",
  from: "draining" | "pending" | "unsent" = "draining",
  mode: "route" | "lease" = "route"
) =>
  Effect.gen(function* moveIntent() {
    const sql = yield* SqlClient.SqlClient;
    const { table } = yield* journalTable(mode);
    const abandoned = phase === "abandoned";
    const rows = yield* sql`UPDATE ${table} SET
        phase=CASE WHEN ${abandoned} AND claim_digest IS NOT NULL THEN 'claimed' ELSE ${phase} END,
        outcome=CASE WHEN ${abandoned} AND claim_digest IS NULL THEN 'abandoned' ELSE NULL END,
        resolved_at=CASE WHEN ${abandoned} AND claim_digest IS NULL THEN clock_timestamp() ELSE NULL END
        WHERE id=${id} AND pool=${token.pool} AND generation=${token.generation}
        AND outcome IS NULL AND (phase=${from} OR (${from}='unsent' AND phase IN ('draining','pending'))) RETURNING id`;
    // Another cleanup or a prior attempt with a lost reply may already
    // have released this unsent intent.
    if (rows.length !== 1 && from !== "unsent") {
      return yield* blocked;
    }
  });

export const abandonUnsent = (
  token: Generation,
  id: string,
  mode: "route" | "lease"
) => move(token, id, "abandoned", "pending", mode);

export const waitForIdle = (
  token: Generation,
  account: string,
  id: string,
  drain: Drain,
  started: bigint,
  transaction: <A, E>(
    body: Effect.Effect<A, E, SqlClient.SqlClient>
  ) => Effect.Effect<A, unknown>,
  disconnected?: AbortSignal
) =>
  Effect.gen(function* drainSlot() {
    const refresh = yield* RefreshDrain;
    const excluded = refresh ? yield* Clock.monotonicTimeNanos : started;
    const deadline = excluded + BigInt(drain.drainMs) * 1_000_000n;
    const cancelled = () =>
      refresh?.stopping?.() === true || disconnected?.aborted === true;
    if (refresh && !cancelled()) {
      yield* refresh.reserved;
    }
    const remaining = Clock.monotonicTimeNanos.pipe(
      Effect.map((now) => Number(deadline - now) / 1_000_000)
    );
    const poll = transaction(
      Effect.gen(function* advance() {
        const count = yield* lockSlot(token, account, drain);
        if (cancelled() || (yield* remaining) <= 0) {
          yield* move(token, id, "abandoned");
          return count > 0 ? ("busy" as const) : ("abandoned" as const);
        }
        if (count > 0) {
          return "draining" as const;
        }
        yield* move(token, id, "pending");
        return "pending" as const;
      })
    );
    while (true) {
      const phase = yield* poll.pipe(
        Effect.mapError(() => new AccountBlocked())
      );
      if (phase === "busy" && !cancelled()) {
        refresh?.timedOut();
      }
      if (phase === "abandoned" || phase === "busy") {
        return yield* Effect.fail(new DrainTimeout());
      }
      if (phase === "pending") {
        if (cancelled() || (yield* remaining) <= 0) {
          // We received the commit but have not entered the swap yet.
          yield* transaction(
            lockSlot(token, account, drain).pipe(
              Effect.andThen(move(token, id, "abandoned", "pending"))
            )
          ).pipe(Effect.mapError(() => new AccountBlocked()));
          return yield* Effect.fail(new DrainTimeout());
        }
        return;
      }
      const left = yield* remaining;
      if (left > 0) {
        // Poll at most every 50 ms to bound lock traffic while streaming
        // turns finish. Never sleep past the remaining drain budget.
        yield* Effect.sleep(Math.min(50, Math.ceil(left)));
      }
    }
  });

// Interruptions during the commit or its reply cannot leave a slot reserved.
// Only the wait is interruptible. Once a swap starts its result may be unknown.
export const reserveAndDrain = <E>(
  token: Generation,
  account: string,
  reserve: Effect.Effect<{ id: string; wait: boolean }, E>,
  drain: Drain | undefined,
  transaction: <A, F>(
    body: Effect.Effect<A, F, SqlClient.SqlClient>
  ) => Effect.Effect<A, unknown>,
  disconnected?: AbortSignal
) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* acquireSlot() {
      const started = yield* Clock.monotonicTimeNanos;
      const { id, wait } = yield* reserve;
      const idle =
        drain && wait
          ? waitForIdle(
              token,
              account,
              id,
              drain,
              started,
              transaction,
              disconnected
            )
          : Effect.void;
      yield* restore(idle).pipe(
        // No swap has started. Keep the original failure even if cleanup
        // cannot reach the journal. Startup recovers any remaining intent.
        Effect.onExit((exit) =>
          Exit.isFailure(exit)
            ? transaction(
                move(
                  token,
                  id,
                  "abandoned",
                  "unsent",
                  drain ? "route" : "lease"
                )
              ).pipe(
                Effect.retry({
                  times: 2,
                  while: (error) => !(error instanceof LeaseLost),
                  schedule: Schedule.spaced(
                    Math.min(25, Math.floor((drain?.drainMs ?? 500) / 20))
                  ),
                }),
                Effect.tapCause(() => {
                  drain?.onAbandonFailure?.();
                  return Effect.logWarning("drain_abandon_failed");
                }),
                Effect.ignoreCause
              )
            : Effect.void
        )
      );
      return id;
    })
  );
