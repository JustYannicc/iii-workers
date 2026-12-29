// The resets gateway::resets::use-when-empty has used, one list per proxy in iii's state: for the page, the
// notices, and a second gateway on the engine. Accounts are hashes, or the proxy's own index.
import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";

import { present } from "./fields.ts";
import type { Connection } from "./management.ts";
import { ResetOutcome } from "./resets-contract.ts";
import { hashOf, SCOPE } from "./resets-record.ts";

const MOST_USES = 100;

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
const decodeUses = Schema.decodeUnknownOption(Schema.Array(Use));

export type SavedUse = typeof Use.Type;

const keyOf = ({ instance }: Connection) =>
  `when-empty/${hashOf(instance.name, instance.url)}`;

/** The uses, oldest first. Fails when the state cannot be read as such. */
export const usesOf = (connection: Connection) =>
  Effect.gen(function* readUses() {
    const stored = yield* call(stateGet, {
      key: keyOf(connection),
      scope: SCOPE,
    }).pipe(Effect.mapError(() => "no_record" as const));
    if (stored === null || stored === undefined) {
      return;
    }
    const uses = decodeUses(stored);
    return Option.isSome(uses)
      ? uses.value
      : yield* Effect.fail("no_record" as const);
  });

/** Changes the uses as they are now; false when `change` wants nothing, or others kept writing. */
export const changeUses = (
  connection: Connection,
  change: (uses: readonly SavedUse[]) => readonly SavedUse[] | undefined
) =>
  Effect.gen(function* changeList() {
    for (let turn = 0; turn < 5; turn += 1) {
      const uses = yield* usesOf(connection);
      const next = change(uses ?? [])?.slice(-MOST_USES);
      if (next === undefined) {
        return false;
      }
      const { swapped } = yield* call(stateSwap, {
        ...present({ expected: uses }),
        key: keyOf(connection),
        scope: SCOPE,
        value: next,
      }).pipe(Effect.mapError(() => "no_record" as const));
      if (swapped) {
        return true;
      }
    }
    return false;
  });
