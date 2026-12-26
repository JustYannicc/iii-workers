// The notices to the person that are over and still to be taken back, by their ids. Each kind of
// notice has a list of its own: only the look that keeps a kind's records may empty its list, since
// a record that still names an id on it was left behind by a stop and is put right first.
import { Effect, Option, Schema } from "effect";
import { call, saidOnce } from "iii-effect";

import { withdrawNotice } from "./callees.ts";
import { collection } from "./records.ts";

/** The list kept in `scope`. `what` it takes back is what the log says when notify does not. */
export const noticesOver = (scope: string, what: string) => {
  const over = collection(scope, Schema.Struct({ id: Schema.String }));
  /** Takes these back. What notify does not take in now stays for the next look. */
  const takeBack = (ids: readonly string[]) =>
    Effect.gen(function* takingBack() {
      for (const id of ids) {
        const answer = yield* call(
          withdrawNotice,
          { deliveryId: id },
          { timeout: "10 seconds" }
        ).pipe(saidOnce(`taking back ${what}`, { say: "kind" }));
        if (Option.isNone(answer)) {
          return;
        }
        yield* over.remove(id);
      }
    });
  return {
    /** Written down before anything else changes, so that a crash leaves none standing. */
    add: (ids: readonly string[]) =>
      Effect.forEach(ids, (id) => over.set(id, { id }), { discard: true }),
    /** The ids of those still to be taken back. */
    ids: over.list.pipe(
      Effect.map((all): ReadonlySet<string> => new Set(all.map(({ id }) => id)))
    ),
    /** Every one: for a look alone, which has seen to the records that name them. */
    takeAllBack: over.list.pipe(
      Effect.flatMap((all) => takeBack(all.map(({ id }) => id)))
    ),
    takeBack,
  };
};
