// An archive cut into calls of watching::archives::import. All plays of one item go in one call,
// so a dry run, which writes nothing between calls, sees every repeat among them.
import { ARCHIVE_BATCH } from "../src/archive.contracts.ts";
import type { ArchivePlay, importArchive } from "../src/archive.contracts.ts";
import type { Archived } from "./ryot.ts";

type Batch = Omit<typeof importArchive.input.Type, "archive" | "dry_run">;
export type Counts = typeof importArchive.output.Type;

const chunks = <A>(values: readonly A[]): A[][] =>
  Array.from({ length: Math.ceil(values.length / ARCHIVE_BATCH) }, (_, part) =>
    values.slice(part * ARCHIVE_BATCH, (part + 1) * ARCHIVE_BATCH)
  );

const playBatches = (plays: readonly ArchivePlay[]): ArchivePlay[][] => {
  const byItem = Map.groupBy(plays, ({ item }) => `${item.service} ${item.id}`);
  const batches: ArchivePlay[][] = [];
  for (const group of byItem.values()) {
    const last = batches.at(-1);
    if (last !== undefined && last.length + group.length <= ARCHIVE_BATCH) {
      last.push(...group);
    } else {
      batches.push(...chunks(group));
    }
  }
  return batches;
};

/** The calls, in order. Entries go with their lists, so a dry run knows the lists they are on. */
export const batchesOf = ({
  entries,
  lists,
  plays,
  ratings,
}: Omit<Archived, "leftOut">): Batch[] => [
  ...chunks(lists).map((part) => ({ lists: part })),
  ...chunks(entries).map((part) => {
    const on = new Set(part.map(({ list }) => list));
    return { entries: part, lists: lists.filter(({ key }) => on.has(key)) };
  }),
  ...chunks(ratings).map((part) => ({ ratings: part })),
  ...playBatches(plays).map((part) => ({ plays: part })),
];

const sum = (values: readonly number[]) =>
  values.reduce((all, value) => all + value, 0);

/** Every call's counts as one. A list sent again with its entries is counted the first time only. */
export const total = (
  parts: readonly { readonly batch: Batch; readonly counts: Counts }[]
): Counts => {
  const all = (pick: (counts: Counts) => number) =>
    sum(parts.map(({ counts }) => pick(counts)));
  const alone = parts.filter(({ batch }) => batch.entries === undefined);
  return {
    entries: {
      added: all(({ entries }) => entries.added),
      already: all(({ entries }) => entries.already),
      updated: all(({ entries }) => entries.updated),
      orphaned: all(({ entries }) => entries.orphaned),
    },
    lists: {
      added: sum(alone.map(({ counts }) => counts.lists.added)),
      already: sum(alone.map(({ counts }) => counts.lists.already)),
      updated: sum(alone.map(({ counts }) => counts.lists.updated)),
    },
    plays: {
      added: all(({ plays }) => plays.added),
      already: all(({ plays }) => plays.already),
      conflicts: all(({ plays }) => plays.conflicts),
      matched: all(({ plays }) => plays.matched),
      repeated: all(({ plays }) => plays.repeated),
      updated: all(({ plays }) => plays.updated),
    },
    ratings: {
      added: all(({ ratings }) => ratings.added),
      already: all(({ ratings }) => ratings.already),
      updated: all(({ ratings }) => ratings.updated),
    },
  };
};
