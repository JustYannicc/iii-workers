// Which things on lists are one. A list has no time to go by, as the history has, so nothing is
// told by its name: a remake has its film's, and two servers give one id to different films. Two
// things are one when they have a key in common.
import type { Item } from "./shapes.ts";

/** The numbers without which a catalogue id can be the whole show's. */
const isNumbered = ({ kind, show }: Item) =>
  (kind !== "season" && kind !== "episode") ||
  (show?.season !== undefined &&
    (kind === "season" || show.episode !== undefined));

/** Everything that names exactly this thing. */
export const keysOf = (item: Item): string[] => {
  const { account = "", external_ids, id, kind, service, show, title } = item;
  const catalogued = isNumbered(item) ? Object.entries(external_ids ?? {}) : [];
  const numbers = [show?.season ?? null, show?.episode ?? null];
  // Only an episode or a season can share its catalogue id with others of its show.
  const apart = kind === "episode" || kind === "season" ? numbers : [];
  const keys = [
    JSON.stringify(["id", service, account, id]),
    ...catalogued.map((each) =>
      JSON.stringify(["catalogue", kind, ...apart, ...each])
    ),
  ];
  // A service without catalogues has one id for everybody, whatever the account; where two
  // accounts use an id for two things, what they are called tells.
  if (catalogued.length === 0) {
    const name = [kind, title, show?.title ?? null, ...numbers];
    keys.push(JSON.stringify(["called", service, id, ...name]));
  }
  return keys;
};

/** The item with every catalogue id its other places have, which leads back to them. */
export const withIdsOf = (item: Item, others: readonly Item[]): Item => {
  const known = new Map(
    [...others, item].flatMap(({ external_ids }) =>
      Object.entries(external_ids ?? {})
    )
  );
  return known.size === 0
    ? item
    : { ...item, external_ids: Object.fromEntries(known) };
};

/** What is known under each key. */
export class ByKey<A> {
  readonly #under = new Map<string, Set<A>>();

  add(keys: Iterable<string>, value: A): void {
    for (const key of keys) {
      const there = this.#under.get(key);
      if (there === undefined) {
        this.#under.set(key, new Set([value]));
      } else {
        there.add(value);
      }
    }
  }

  /** Everything known under any of the keys, each once. */
  of(keys: Iterable<string>): A[] {
    const found = new Set<A>();
    for (const key of keys) {
      for (const value of this.#under.get(key) ?? []) {
        found.add(value);
      }
    }
    return [...found];
  }
}

/** Several finds that turned out to be one thing, and every key any of them has. */
export interface Together<A> {
  readonly keys: ReadonlySet<string>;
  readonly parts: readonly A[];
}

/**
 * Puts together what has a key in common, also by way of a third: the same groups whatever the
 * order, each where its first part stood and its parts in the order given.
 */
export const together = <A>(
  parts: readonly A[],
  itemOf: (part: A) => Item
): Together<A>[] => {
  const byKey = new ByKey<number>();
  const keys = parts.map((part) => keysOf(itemOf(part)));
  for (const [index, each] of keys.entries()) {
    byKey.add(each, index);
  }
  const seen = new Set<number>();
  const groups: Together<A>[] = [];
  for (const first of parts.keys()) {
    if (seen.has(first)) {
      continue;
    }
    seen.add(first);
    const members = [first];
    const all = new Set<string>();
    // Grows while it is walked, until no key leads to a part that is not in it.
    for (const member of members) {
      for (const key of keys[member] ?? []) {
        all.add(key);
      }
      for (const next of byKey.of(keys[member] ?? [])) {
        if (!seen.has(next)) {
          seen.add(next);
          members.push(next);
        }
      }
    }
    groups.push({
      keys: all,
      parts: members
        .toSorted((a, b) => a - b)
        .flatMap((index) => parts.slice(index, index + 1)),
    });
  }
  return groups;
};
