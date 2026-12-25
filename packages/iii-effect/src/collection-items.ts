// What a collection holds, and the same collection made again from other items. A log entry that
// holds a failure is written with a copy (logged-failures.ts), and the copy stays the kind it was:
// JSON says nothing of a Map's entries, and a list in its place would write them all.
import {
  Chunk,
  HashMap,
  HashSet,
  MutableHashMap,
  MutableHashSet,
  Predicate,
} from "effect";
import type { Cause } from "effect";

type Item = Cause.Die["defect"];
type Say = (item: Item) => Item;

export interface Collection {
  /** Every item in it, a map's keys among them. */
  readonly items: readonly Item[];
  /** A collection of the same kind, each item as `say` has it. */
  readonly remade: (say: Say) => Item;
}

const ofItems = (
  items: readonly Item[],
  make: (items: readonly Item[]) => Item
): Collection => ({ items, remade: (say) => make(items.map(say)) });

const ofEntries = (
  entries: readonly (readonly [Item, Item])[],
  make: (entries: readonly (readonly [Item, Item])[]) => Item
): Collection => ({
  items: entries.flat(),
  remade: (say) =>
    make(entries.map(([key, item]) => [say(key), say(item)] as const)),
});

/** `value` as a collection: a list, a Map, a Set or one of Effect's; undefined for anything else. */
export const collectionOf = (value: Item): Collection | undefined => {
  if (Array.isArray(value)) {
    return ofItems(value, (items) => items);
  }
  if (!Predicate.hasProperty(value, Symbol.iterator)) {
    return undefined;
  }
  if (value instanceof Map) {
    return ofEntries([...value], (entries) => new Map(entries));
  }
  if (value instanceof Set) {
    return ofItems([...value], (items) => new Set(items));
  }
  if (Chunk.isChunk(value)) {
    return ofItems([...value], Chunk.fromIterable);
  }
  if (HashMap.isHashMap(value)) {
    return ofEntries([...value], HashMap.fromIterable);
  }
  if (HashSet.isHashSet(value)) {
    return ofItems([...value], HashSet.fromIterable);
  }
  if (MutableHashMap.isMutableHashMap(value)) {
    return ofEntries([...value], MutableHashMap.fromIterable);
  }
  return MutableHashSet.isMutableHashSet(value)
    ? ofItems([...value], MutableHashSet.fromIterable)
    : undefined;
};
