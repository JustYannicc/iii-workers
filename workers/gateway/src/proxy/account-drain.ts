import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { Generation } from "iii-effect-adapters/generation";

import type { Slot } from "../routing/types.ts";

export class DrainTimeout extends Schema.TaggedError<DrainTimeout>()(
  "DrainTimeout",
  {}
) {}

const blocked = Effect.fail("unavailable" as const);

export type LiveHolds = (
  lease: Pick<Generation, "pool" | "generation">,
  slot: Slot
) => Effect.Effect<number, unknown, SqlClient.SqlClient>;

export interface Drain {
  readonly slots: readonly Slot[];
  readonly liveHolds: LiveHolds;
  readonly drainMs: number;
}

export const lockSlot = (token: Generation, account: string, drain: Drain) =>
  Effect.gen(function* lockRoute() {
    const slot = drain.slots.find((candidate) => candidate.account === account);
    if (!slot || !Number.isSafeInteger(drain.drainMs) || drain.drainMs < 1) {
      return yield* blocked;
    }
    const count = yield* drain.liveHolds(
      { pool: token.pool, generation: token.generation },
      slot
    );
    if (!Number.isSafeInteger(count) || count < 0) {
      return yield* blocked;
    }
    return count;
  });

const move = (
  token: Generation,
  id: string,
  phase: "pending" | "abandoned",
  from: "draining" | "pending" = "draining"
) =>
  Effect.gen(function* moveIntent() {
    const sql = yield* SqlClient.SqlClient;
    const abandoned = phase === "abandoned";
    const rows = yield* sql`UPDATE pool_account_audit SET
        phase=CASE WHEN ${abandoned} AND claim_digest IS NOT NULL THEN 'claimed' ELSE ${phase} END,
        outcome=CASE WHEN ${abandoned} AND claim_digest IS NULL THEN 'abandoned' ELSE NULL END,
        resolved_at=CASE WHEN ${abandoned} AND claim_digest IS NULL THEN clock_timestamp() ELSE NULL END
        WHERE id=${id} AND pool=${token.pool} AND generation=${token.generation}
        AND outcome IS NULL AND phase=${from} RETURNING id`;
    if (rows.length !== 1) {
      return yield* blocked;
    }
  });

// The polling deadline starts before the draining row commits. A blocked
// lock or a late commit can delay the answer, never authorize a late swap.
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
    const deadline = started + BigInt(drain.drainMs) * 1_000_000n;
    const remaining = Clock.currentTimeNanos.pipe(
      Effect.map((now) => Number(deadline - now) / 1_000_000)
    );
    const poll = transaction(
      Effect.gen(function* advance() {
        const count = yield* lockSlot(token, account, drain);
        if (disconnected?.aborted === true || (yield* remaining) <= 0) {
          yield* move(token, id, "abandoned");
          return "abandoned" as const;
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
        Effect.mapError(() => "unavailable" as const)
      );
      if (phase === "abandoned") {
        return yield* Effect.fail(new DrainTimeout());
      }
      if (phase === "pending") {
        if ((yield* remaining) <= 0) {
          // We received the commit but have not entered the swap yet.
          yield* transaction(
            lockSlot(token, account, drain).pipe(
              Effect.andThen(move(token, id, "abandoned", "pending"))
            )
          ).pipe(Effect.mapError(() => "unavailable" as const));
          return yield* Effect.fail(new DrainTimeout());
        }
        return;
      }
      const left = yield* remaining;
      if (left > 0) {
        yield* Effect.sleep(Math.min(50, Math.ceil(left)));
      }
    }
  });
