// The page's state, data and calls, as Effect atoms: no React here, so tests read them directly.
import * as Atom from "effect/reactivity/Atom";
import { action, query } from "iii-effect-ui";

import {
  bringBack,
  checkNote,
  onChange,
  pageNotes,
  pageText,
  pageVersions,
} from "../../src/contract/page.ts";
import type { Known } from "../../src/contract/page.ts";

/** Every note, read again whenever the vault moves, whoever changed it. */
export const notes = query(pageNotes, {}, [onChange]);

/** What is typed to find a note. */
export const wanted = Atom.make("");

/** The note whose versions are shown; undefined for the list. */
export const chosen = Atom.make<string | undefined>(undefined);

/** The version whose text is shown, by its commit. */
export const opened = Atom.make<string | undefined>(undefined);

/** The versions of one note. */
export const versionsOf = Atom.family((id: string) =>
  query(pageVersions, { id }, [onChange])
);

/** What a note said in one version. A person's whole text: it is not kept for the next visit. */
export const textOf = Atom.family((version: string) => {
  const [commit = "", ...id] = version.split(" ");
  return query(pageText, { commit, id: id.join(" ") }, [bringBack], {
    remember: false,
  });
});

/** Names a version for `textOf`. */
export const versionOf = (id: string, commit: string) => `${commit} ${id}`;

/** Makes a note what it was in one version. */
export const bringVersionBack = action(bringBack);

/** Says that the person has checked a note as it is now. */
export const sayChecked = action(checkNote);

/** How many notes are listed at once: more are found by typing. */
export const MOST = 100;

/** The notes whose path has every word typed, in any case. */
export const matching = (all: readonly Known[], typed: string) => {
  const words = typed.toLowerCase().split(/\s+/u).filter(Boolean);
  return all.filter(({ path }) => {
    const lower = path.toLowerCase();
    return words.every((word) => lower.includes(word));
  });
};
