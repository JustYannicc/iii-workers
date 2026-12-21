// Lease-fenced moves of a grant attempt. A move names the states it may leave, and the row must
// belong to the lease's pool and generation (recovery alone takes rows of older generations).
import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { leased, locate, refuse } from "./fence.ts";
import type { GrantLease } from "./fence.ts";
import { ATTEMPT_COLUMNS, attemptTime, mapAttempt } from "./store.ts";
import type {
  AttemptRow,
  GrantAttempt,
  GrantAttemptState,
  Reconciliation,
} from "./store.ts";

/**
 * Says which slot moved to which phase, and nothing else: no grant, provider or count. Only a
 * drain beginning and recovery are logged. A drain begins when the grant policy picks, from a
 * forecast of the pool's demand, which is coarse; recovery runs at startup. A drain ending, and
 * every move after it, happens just after the account's last live request ended, so its log time
 * would tell when that was, and is not logged.
 */
export const announce = (slot: string, phase: GrantAttemptState) =>
  Effect.logInfo("grant_phase").pipe(Effect.annotateLogs({ phase, slot }));

interface Move {
  readonly from: readonly GrantAttemptState[];
  readonly to: GrantAttemptState;
  readonly at: number;
  readonly redemptionOutcome?:
    | "accepted"
    | "rejected"
    | "uncertain"
    | undefined;
  readonly reconciliation?: Reconciliation | undefined;
  readonly quarantineReason?: string | undefined;
}

// The moves a caller may ask for. A drain step moves `draining` itself (drain.ts), and recovery
// its own three (below). Nothing leaves a finished state, and nothing abandons a started call.
const MOVES: readonly (readonly [GrantAttemptState, GrantAttemptState])[] = [
  ["draining", "abandoned"],
  ["prepared", "abandoned"],
  ["prepared", "started"],
  ["started", "pending_reconciliation"],
  ["started", "uncertain"],
  ["pending_reconciliation", "reconciled"],
  ["pending_reconciliation", "not_applied"],
  ["pending_reconciliation", "quarantined"],
];

const permitted = (move: Move) =>
  move.from.length > 0 &&
  move.from.every((from) =>
    MOVES.some(([left, right]) => left === from && right === move.to)
  );

/** Inside a leased transaction: move one row of this generation, or answer undefined. */
export const moveInTransaction = (
  schema: string,
  lease: GrantLease,
  attempt: Pick<GrantAttempt, "attemptId" | "accountId">,
  move: Move
) =>
  Effect.gen(function* moveAttempt() {
    if (!permitted(move)) {
      return yield* refuse("store");
    }
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<AttemptRow>`
      UPDATE ${sql.literal(schema)}.watch_grant_attempts
      SET state = ${move.to}, updated_at = ${attemptTime(move.at)},
          redemption_outcome = COALESCE(${move.redemptionOutcome ?? null}, redemption_outcome),
          reconciliation = COALESCE(${move.reconciliation ?? null}, reconciliation),
          quarantine_reason = CASE WHEN ${move.to} = 'quarantined'
            THEN ${move.quarantineReason ?? null} ELSE NULL END
      WHERE attempt_id = ${attempt.attemptId} AND account_id = ${attempt.accountId}
        AND pool = ${lease.pool} AND generation = ${lease.generation}
        AND state IN ${sql.in(move.from)}
      RETURNING ${sql.literal(ATTEMPT_COLUMNS)}`;
    return row === undefined ? undefined : mapAttempt(row);
  });

// A newer owner's row means this lease is stale, whatever the lease row says.
const requireNoNewerOwner = (schema: string, lease: GrantLease) =>
  Effect.gen(function* checkOwner() {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ newer: boolean }>`SELECT EXISTS (
      SELECT 1 FROM ${sql.literal(schema)}.watch_grant_attempts
      WHERE pool = ${lease.pool} AND generation > ${lease.generation}) AS newer`;
    if (row?.newer !== false) {
      return yield* refuse("lease");
    }
  });

/** Moves this generation's attempt. Answers undefined when it was not in a `from` state. */
export const moveGrantAttempt = (
  lease: GrantLease,
  attempt: Pick<GrantAttempt, "attemptId" | "accountId">,
  move: Move
) =>
  leased(
    lease,
    Effect.gen(function* fencedMove() {
      const schema = yield* locate("beside");
      yield* requireNoNewerOwner(schema, lease);
      return yield* moveInTransaction(schema, lease, attempt, move);
    })
  );

/** Gives up an attempt that never reached the provider, so the grant may be tried again. */
export const abandonGrantAttempt = (
  lease: GrantLease,
  attempt: Pick<GrantAttempt, "attemptId" | "accountId">,
  at: number
) =>
  moveGrantAttempt(lease, attempt, {
    at,
    from: ["draining", "prepared"],
    to: "abandoned",
  });

/**
 * Commits `started` before the one external call. Only a prepared attempt of this generation
 * moves, and `prepared` is reached only by a drain that counted no live holds.
 */
export const startGrantAttempt = (
  lease: GrantLease,
  attempt: Pick<GrantAttempt, "attemptId" | "accountId">,
  at: number
) =>
  moveGrantAttempt(lease, attempt, { at, from: ["prepared"], to: "started" });

export interface Recovered {
  /** Attempts left for reconciliation, now owned by this generation. */
  readonly reconcile: readonly GrantAttempt[];
}

/**
 * After a takeover: what an older generation left behind, per the contract. `draining` and
 * `prepared` never reached the provider and are abandoned. `started` may have, so it becomes
 * `uncertain` and stays excluded until an operator reconciles it; it is never retried.
 * `pending_reconciliation` is taken over and reconciled again. `uncertain` and `quarantined`
 * wait for the operator.
 */
export const recoverGrantAttempts = (lease: GrantLease, at: number) =>
  leased(
    lease,
    Effect.gen(function* recoverAttempts() {
      const schema = yield* locate("beside");
      yield* requireNoNewerOwner(schema, lease);
      const sql = yield* SqlClient.SqlClient;
      const table = sql`${sql.literal(schema)}.watch_grant_attempts`;
      const older = sql`pool = ${lease.pool} AND generation < ${lease.generation}`;
      const time = attemptTime(at);
      const released = yield* sql<{ account_id: string }>`UPDATE ${table}
        SET state = 'abandoned', generation = ${lease.generation}, updated_at = ${time}
        WHERE ${older} AND state IN ('draining', 'prepared') RETURNING account_id`;
      const unsure = yield* sql<{ account_id: string }>`UPDATE ${table}
        SET state = 'uncertain', generation = ${lease.generation}, updated_at = ${time}
        WHERE ${older} AND state = 'started' RETURNING account_id`;
      const reconcile = yield* sql<AttemptRow>`UPDATE ${table}
        SET generation = ${lease.generation}
        WHERE ${older} AND state = 'pending_reconciliation'
        RETURNING ${sql.literal(ATTEMPT_COLUMNS)}`;
      return {
        moved: [
          ...released.map((row) => [row.account_id, "abandoned"] as const),
          ...unsure.map((row) => [row.account_id, "uncertain"] as const),
        ],
        reconcile: reconcile.map(mapAttempt),
      };
    })
  ).pipe(
    Effect.tap(({ moved }) =>
      Effect.forEach(moved, ([slot, phase]) => announce(slot, phase), {
        discard: true,
      })
    ),
    Effect.map(({ reconcile }): Recovered => ({ reconcile }))
  );
