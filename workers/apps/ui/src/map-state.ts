// The map's state: which of the two views is open, and the map as it was read. No React here.
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { query, tabReturn } from "iii-effect-ui";

import { changed, map } from "../../src/page-contracts.ts";

export type View = "list" | "map";

/** What the page shows while no app is open. */
export const view = Atom.make<View>("list");

/** Read again when an app comes or goes, and when the person comes back to the tab. */
export const mapRead = query(map, {}, [changed, tabReturn], {
  // Nobody may observe it, which would keep it from the next visit; it holds names, no secret.
  remember: true,
});

/** The map as last read, also while it is read again. */
export const drawn = Atom.make((get) =>
  Option.getOrUndefined(AsyncResult.value(get(mapRead)))
);

const MISSING = {
  accounts: "which accounts are connected",
  routes: "whether the routes are up",
  sites: "which site takes which route",
} as const;

/** What the map lacks since a worker did not answer, in words; none when nothing does. */
export const lacks = Atom.make((get): string | undefined => {
  const unread = get(drawn)?.unread ?? [];
  return unread.length === 0
    ? undefined
    : new Intl.ListFormat("en").format(unread.map((part) => MISSING[part]));
});
