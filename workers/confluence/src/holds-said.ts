// How a line names what it cannot show of a text. It is never cut away: when the names do not fit,
// their number stands there, and that the text has to be looked at. A change of a page names only
// what is new, changed or gone; what the page holds already and keeps is not said again.
import { cut } from "atlassian";

import type { Held } from "./storage-holds.ts";

/** How much of a hidden text an entry repeats; its mark stands for all of it. */
const MOST_OF_HIDDEN = 40;

/** What a page holds, as pages::get answers it and a call hands it back: `macro include 1f3a…`. */
export const asEntry = ({ kind, label, mark }: Held) =>
  `${kind} ${kind === "hidden" ? cut(label, MOST_OF_HIDDEN) : label} ${mark}`;

const ENTRY = /^(?<kind>element|hidden|macro) (?<label>.*) (?<mark>\S+)$/su;
type Kind = Held["kind"];
const KINDS: ReadonlyMap<string, Kind> = new Map([
  ["element", "element"],
  ["hidden", "hidden"],
  ["macro", "macro"],
]);

/** The entries a call hands back; undefined when one is none. */
export const fromEntries = (
  entries: readonly string[]
): readonly Held[] | undefined => {
  const held = entries.flatMap((entry) => {
    const groups = ENTRY.exec(entry)?.groups;
    const kind = KINDS.get(groups?.kind ?? "");
    return kind === undefined
      ? []
      : [{ kind, label: groups?.label ?? "", mark: groups?.mark ?? "" }];
  });
  return held.length === entries.length ? held : undefined;
};

/** `these` without as many of each as `others` has, by what `of` says of one. */
const without = (
  these: readonly Held[],
  others: readonly Held[],
  of: (one: Held) => string
) => {
  const left = new Map<string, number>();
  for (const other of others) {
    left.set(of(other), (left.get(of(other)) ?? 0) + 1);
  }
  return these.filter((one) => {
    const count = left.get(of(one)) ?? 0;
    left.set(of(one), count - 1);
    return count <= 0;
  });
};
const isSame = ({ kind, mark }: Held) => `${kind} ${mark}`;
const isAlike = ({ kind, label }: Held) =>
  // Hidden words that are others have no name in common: the new ones are said, the old ones go.
  kind === "hidden" ? kind : `${kind} ${label}`;

const named = (held: readonly Held[]) => {
  const counts = new Map<string, number>();
  for (const { label } of held) {
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts]
    .map(([label, count]) => (count === 1 ? label : `${label} (${count})`))
    .join(", ");
};
const of = (held: readonly Held[], kind: Kind) =>
  held.filter((one) => one.kind === kind);

const WHAT = [
  ["macro", "MACROS"],
  ["element", "ELEMENTS"],
] as const;
const listed = (does: string, held: readonly Held[], why: string) =>
  WHAT.flatMap(([kind, what]) => {
    const some = of(held, kind);
    return some.length === 0 ? [] : [`${does} ${what}${why}: ${named(some)}`];
  });

/** The shortest texts a line is tried with: from there on it can say how many, not which. */
const NO_ROOM = 12;

/** What a text holds, against what stood there before when it changes something. */
export const holdsSaid = (
  now: readonly Held[],
  most: number,
  before?: readonly Held[]
): readonly string[] => {
  const old = before ?? [];
  const other = without(now, old, isSame);
  const gone = without(old, now, isSame);
  const fresh = without(other, gone, isAlike);
  const changed = without(other, fresh, isSame);
  const removed = without(gone, other, isAlike);
  const hidden = [...of(fresh, "hidden"), ...of(changed, "hidden")];
  const unhidden = of(removed, "hidden").length;
  const names = [
    ...hidden.map(
      ({ label }) => `HIDES FROM ITS READERS the text ${cut(label, most)}`
    ),
    ...listed("HOLDS", fresh, " this line can't show"),
    ...listed("CHANGES THE", changed, ""),
    ...listed("REMOVES THE", removed, ""),
    ...(unhidden === 0 ? [] : [`REMOVES HIDDEN TEXTS: ${unhidden}`]),
  ];
  const counts = [
    ["HIDES", hidden.length],
    ["HOLDS", fresh.length - of(fresh, "hidden").length],
    ["CHANGES", changed.length - of(changed, "hidden").length],
    ["REMOVES", removed.length],
  ] as const;
  const some = counts.flatMap(([does, count]) =>
    count === 0 ? [] : [`${does} ${count}`]
  );
  const count = `${some.join(", ")} macros, elements or texts this line can't show: ${before === undefined ? "read the whole text" : "open the page"} before you say yes`;
  // Where there is room for the names, or they take no more than their number, they are said.
  return most > NO_ROOM || names.join(", ").length <= count.length
    ? names
    : [count];
};
