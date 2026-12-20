// Who is home is not handed out: the entities of the kinds the `withheld` setting names (person
// and device_tracker by default) leave home by no door. Every door asks this one rule. home's own
// judging reads presence from the backends' reach (`nobodyHome`), which never comes through here.
import { Effect } from "effect";

import { NotFound } from "./contracts/errors.ts";
import { kindOfId } from "./model.ts";
import { settings } from "./settings.ts";

/** Whether home keeps this entity to itself: its id's kind is withheld, case aside. */
export const isWithheld = (withheld: readonly string[], id: string) => {
  const kind = kindOfId(id).toLowerCase();
  return withheld.some((each) => each.trim().toLowerCase() === kind);
};

/** The rule as the settings say it now: whether an entity id is withheld. */
export const withheldNow = settings.get.pipe(
  Effect.map(
    ({ withheld }) =>
      (id: string) =>
        isWithheld(withheld, id)
  )
);

/** The items home hands out, each known by the entity id `idOf` reads. */
export const handedOut =
  <A>(idOf: (item: A) => string) =>
  (items: readonly A[]) =>
    withheldNow.pipe(
      Effect.map((withheld) => items.filter((item) => !withheld(idOf(item))))
    );

/**
 * Fails as NotFound when an entity id a caller passed is withheld, the same answer as for one that
 * is not there, so a caller cannot tell it exists.
 */
export const refuseWithheld = (ids: readonly string[]) =>
  Effect.gen(function* notHandedOut() {
    const withheld = yield* withheldNow;
    const found = ids.find(withheld);
    return found === undefined
      ? undefined
      : yield* new NotFound({ id: found, kind: "entity" });
  });
