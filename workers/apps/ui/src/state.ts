// The page's state and data, as Effect atoms: no React here, so tests read them directly. Both
// reads go through the worker's own contracts and are made again when apps::on-changed runs.
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { query } from "iii-effect-ui";

import { changed, get, list } from "../../src/contracts.ts";
import type { AppSummary } from "../../src/shapes.ts";

/** What is typed in the search field. */
export const search = Atom.make("");

/** The app whose view is open, by its name; none while the list is shown. */
export const opened = Atom.make<string | undefined>(undefined);

/** The app whose view was just left: its row takes the focus back. */
export const left = Atom.make<string | undefined>(undefined);

/** Whether the parts of iii are unfolded. */
export const unfolded = Atom.make(false);

/** Every app, as apps::list has them. */
export const apps = query(list, {}, [changed]);

/** One app's view, by its name. */
export const appView = Atom.family((app: string) =>
  query(get, { app }, [changed])
);

/** The list in the parts the page shows, those that match the search. */
export interface Groups {
  readonly automations: readonly AppSummary[];
  readonly apps: readonly AppSummary[];
  readonly partsOfIii: readonly AppSummary[];
}

/** Every word typed is somewhere in the app's title, name or sentence. */
const matches = (words: readonly string[]) => (app: AppSummary) => {
  const text = `${app.title} ${app.app} ${app.description}`.toLowerCase();
  return words.every((word) => text.includes(word));
};

export const groupsOf = (all: readonly AppSummary[], typed: string): Groups => {
  const words = typed.toLowerCase().split(/\s+/u).filter(Boolean);
  const found = all.filter(matches(words));
  const own = found.filter(({ part_of_iii }) => !part_of_iii);
  return {
    apps: own.filter(({ kind }) => kind === "app"),
    automations: own.filter(({ kind }) => kind === "automation"),
    partsOfIii: found.filter(({ part_of_iii }) => part_of_iii),
  };
};

/** What the list shows for the search as it is. */
export const groups = Atom.make((get_) =>
  AsyncResult.map(get_(apps), ({ apps: all }) => groupsOf(all, get_(search)))
);

/** The names of the apps there are, so a link leads only to one that opens. */
export const names = Atom.make(
  (get_): ReadonlySet<string> =>
    new Set(
      AsyncResult.getOrElse(get_(apps), () => ({ apps: [] })).apps.map(
        ({ app }) => app
      )
    )
);
