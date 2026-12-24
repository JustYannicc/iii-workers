// The page's state and data, as Effect atoms: no React here, so tests read them directly. Both
// reads go through the worker's own contracts and are made again when apps::on-changed runs.
import * as Atom from "effect/reactivity/Atom";
import { query } from "iii-effect-ui";

import { changed, get, list } from "../../src/contracts.ts";

/** What is typed in the search field. */
export const search = Atom.make("");

/** The app whose view is open, by its name; none while the list is shown. */
export const opened = Atom.make<string | undefined>(undefined);

/** Every app, as apps::list has them. */
export const apps = query(list, {}, [changed]);

/** One app's view, by its name. */
export const appView = Atom.family((app: string) =>
  query(get, { app }, [changed])
);
