// The resets gateway::resets::use-when-empty has used: one record per proxy in iii's state. Others can
// write there, so the whole record carries a mark made with the proxy's management key, and one without
// the right mark stops the function: nobody makes room for a second use by changing it. Accounts are
// hashes, or the proxy's own index.
import { Buffer } from "node:buffer";
import { timingSafeEqual } from "node:crypto";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";

import { present } from "./fields.ts";
import type { Connection } from "./management.ts";
import { ResetOutcome } from "./resets-contract.ts";
import { hashOf, SCOPE } from "./resets-record.ts";

const MOST_USES = 30;

const Use = Schema.Struct({
  account: Schema.String,
  at: Schema.Int,
  id: Schema.String,
  index: Schema.String,
  /** The account's saved resets once this one is used. */
  left: Schema.Int,
  /** Absent while no answer to it is known. */
  outcome: Schema.optionalKey(ResetOutcome),
  /** The person was sent a notice of it. */
  told: Schema.Boolean,
});
const Marked = Schema.Struct({ mark: Schema.String, uses: Schema.Array(Use) });
const isMarked = Schema.is(Marked);

export type SavedUse = typeof Use.Type;

const keyOf = ({ instance }: Connection) =>
  `when-empty/${hashOf(instance.name, instance.url)}`;

/** The same text for the same uses, in whatever order the state gives their fields back. */
const markOf = (connection: Connection, uses: readonly SavedUse[]) =>
  connection.mark(
    JSON.stringify([
      keyOf(connection),
      uses.map(({ account, at, id, index, left, outcome, told }) => [
        account,
        at,
        id,
        index,
        left,
        outcome ?? null,
        told,
      ]),
    ])
  );

const isSame = (one: string, other: string) => {
  const [a, b] = [Buffer.from(one), Buffer.from(other)];
  return a.length === b.length && timingSafeEqual(a, b);
};

/** The uses, oldest first, with the stored value they came from. Fails on one that is not the gateway's. */
export const usesOf = (connection: Connection) =>
  Effect.gen(function* readUses() {
    const stored = yield* call(stateGet, {
      key: keyOf(connection),
      scope: SCOPE,
    }).pipe(Effect.mapError(() => "no_record" as const));
    if (stored === null || stored === undefined) {
      const none: readonly SavedUse[] = [];
      return { stored: undefined, uses: none };
    }
    if (
      !(
        isMarked(stored) && isSame(stored.mark, markOf(connection, stored.uses))
      )
    ) {
      return yield* Effect.fail("no_record" as const);
    }
    return { stored, uses: stored.uses };
  });

/** Changes the uses as they are now; false when `change` wants nothing, or others kept writing. */
export const changeUses = (
  connection: Connection,
  change: (uses: readonly SavedUse[]) => readonly SavedUse[] | undefined
) =>
  Effect.gen(function* changeRecord() {
    for (let turn = 0; turn < 5; turn += 1) {
      const { stored, uses } = yield* usesOf(connection);
      const next = change(uses)?.slice(-MOST_USES);
      if (next === undefined) {
        return false;
      }
      const { swapped } = yield* call(stateSwap, {
        ...present({ expected: stored }),
        key: keyOf(connection),
        scope: SCOPE,
        value: { mark: markOf(connection, next), uses: next },
      }).pipe(Effect.mapError(() => "no_record" as const));
      if (swapped) {
        return true;
      }
    }
    return false;
  });
