// An archive's ratings, lists and what is on them: brought in once under the archive's own key,
// and brought up to date when the archive says something else later. Nothing the archive no longer
// holds is taken away, and an item the person took off a list stays off.
import { isDeepStrictEqual } from "node:util";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql";

import { inParts, rowsFor } from "./archive-tables.ts";
import type {
  ArchiveEntry,
  ArchiveList,
  ArchiveRating,
} from "./archive.contracts.ts";
import { Item } from "./shapes.ts";
import { unavailable } from "./store.ts";

// The database worker parses a JSON column on some reads and not others.
const KeptItem = Schema.Union([Item, Schema.fromJsonString(Item)]);

/** An archive's list as this layer names it: apart from every other archive's. */
const listId = (archive: string, key: string) => `${archive}:${key}`;

const listNameIn =
  (archive: string) =>
  ({ key }: ArchiveList) =>
    listId(archive, key);

interface Sorted<A> {
  readonly added: readonly A[];
  readonly already: number;
  readonly changed: readonly A[];
}

/** What is new and what changed, by name; of two under one name in a call, the first counts. */
const sortOut = <A, K>(
  given: readonly A[],
  nameOf: (each: A) => string,
  kept: ReadonlyMap<string, K>,
  same: (each: A, kept: K) => boolean
): Sorted<A> => {
  const once = new Map(
    given.toReversed().map((each) => [nameOf(each), each] as const)
  );
  const added: A[] = [];
  const changed: A[] = [];
  for (const [name, each] of once) {
    const before = kept.get(name);
    if (before === undefined) {
      added.push(each);
    } else if (!same(each, before)) {
      changed.push(each);
    }
  }
  return {
    added,
    already: given.length - added.length - changed.length,
    changed,
  };
};

/** Reads what is kept under these names, in parts, by name. */
const keptUnder = <K extends { readonly name: string }, E>(
  names: readonly string[],
  read: (
    part: readonly string[]
  ) => Effect.Effect<readonly K[], E | SqlError.SqlError>
) =>
  Effect.gen(function* reading() {
    const kept = new Map<string, K>();
    for (const part of inParts([...new Set(names)])) {
      for (const each of yield* read(part)) {
        kept.set(each.name, each);
      }
    }
    return kept;
  });

const countsOf = <A>({ added, already, changed }: Sorted<A>) => ({
  added: added.length,
  already,
  updated: changed.length,
});

const RatingRow = Schema.Struct({
  item: KeptItem,
  name: Schema.String,
  rated_at: Schema.NullOr(Schema.String),
  rating: Schema.Finite,
});
const decodeRatings = Schema.decodeUnknownEffect(Schema.Array(RatingRow));

const ratingRow = ({ item, rated_at: ratedAt, rating }: ArchiveRating) => ({
  item: JSON.stringify(item),
  rated_at: ratedAt ?? null,
  rated_ms: ratedAt === undefined ? 0 : Date.parse(ratedAt),
  rating,
});

export const bringRatings = (
  archive: string,
  given: readonly ArchiveRating[],
  dryRun: boolean
) =>
  Effect.gen(function* bringing() {
    const sql = yield* SqlClient.SqlClient;
    const kept = yield* keptUnder(
      given.map(({ key }) => key),
      (part) =>
        sql`SELECT rating_key AS name, item, rating, rated_at FROM watching_ratings
          WHERE archive = ${archive} AND rating_key IN ${sql.in(part)}`.pipe(
          Effect.flatMap(decodeRatings)
        )
    );
    const sorted = sortOut(
      given,
      ({ key }) => key,
      kept,
      (each, before) =>
        each.rating === before.rating &&
        (each.rated_at ?? null) === before.rated_at &&
        isDeepStrictEqual(each.item, before.item)
    );
    if (!dryRun) {
      for (const part of inParts(sorted.added)) {
        yield* sql`INSERT INTO watching_ratings ${sql.insert(
          rowsFor(part, (each) => ({
            archive,
            rating_key: each.key,
            ...ratingRow(each),
          }))
        )}`;
      }
      for (const each of sorted.changed) {
        yield* sql`UPDATE watching_ratings SET ${sql.update(ratingRow(each))} WHERE archive = ${archive} AND rating_key = ${each.key}`;
      }
    }
    return countsOf(sorted);
  }).pipe(Effect.mapError(unavailable));

const ListRow = Schema.Struct({
  description: Schema.NullOr(Schema.String),
  kind: Schema.String,
  name: Schema.String,
  title: Schema.String,
});
const decodeLists = Schema.decodeUnknownEffect(Schema.Array(ListRow));

const listsUnder = (ids: readonly string[]) =>
  Effect.gen(function* reading() {
    const sql = yield* SqlClient.SqlClient;
    return yield* keptUnder(ids, (part) =>
      sql`SELECT id AS name, name AS title, kind, description FROM watching_own_lists WHERE id IN ${sql.in(part)}`.pipe(
        Effect.flatMap(decodeLists)
      )
    );
  });

const listRow = ({ description, kind, name }: ArchiveList) => ({
  description: description ?? null,
  kind,
  name,
});

export const bringLists = (
  archive: string,
  given: readonly ArchiveList[],
  dryRun: boolean
) =>
  Effect.gen(function* bringing() {
    const sql = yield* SqlClient.SqlClient;
    const nameOf = listNameIn(archive);
    const sorted = sortOut(
      given,
      nameOf,
      yield* listsUnder(given.map(nameOf)),
      (each, before) =>
        each.name === before.title &&
        each.kind === before.kind &&
        (each.description ?? null) === before.description
    );
    if (!dryRun) {
      for (const part of inParts(sorted.added)) {
        yield* sql`INSERT INTO watching_own_lists ${sql.insert(
          rowsFor(part, (each) => ({
            archive,
            id: nameOf(each),
            ...listRow(each),
          }))
        )}`;
      }
      for (const each of sorted.changed) {
        yield* sql`UPDATE watching_own_lists SET ${sql.update(listRow(each))} WHERE id = ${nameOf(each)}`;
      }
    }
    return countsOf(sorted);
  }).pipe(Effect.mapError(unavailable));

const EntryRow = Schema.Struct({
  added_at: Schema.NullOr(Schema.String),
  item: KeptItem,
  name: Schema.String,
  position: Schema.Finite,
  removed: Schema.Finite,
});
const decodeEntries = Schema.decodeUnknownEffect(Schema.Array(EntryRow));

/** Whose item it is: an id is unique only within its service and account. */
const accountOf = ({ account = "" }: Item) => account;

/** An entry's name as SQLite's json_array writes it. */
const entryNameIn =
  (archive: string) =>
  ({ item, list }: ArchiveEntry) =>
    JSON.stringify([
      listId(archive, list),
      item.service,
      accountOf(item),
      item.id,
    ]);

const entryRow = ({ added_at: addedAt, item, position }: ArchiveEntry) => ({
  added_at: addedAt ?? null,
  item: JSON.stringify(item),
  position,
});

/** `lists` are those the same call brings, which a dry run has not written. */
export const bringEntries = (
  archive: string,
  given: readonly ArchiveEntry[],
  lists: readonly ArchiveList[],
  dryRun: boolean
) =>
  Effect.gen(function* bringing() {
    const sql = yield* SqlClient.SqlClient;
    const known = new Set([
      ...(yield* listsUnder(
        given.map(({ list }) => listId(archive, list))
      )).keys(),
      ...lists.map(({ key }) => listId(archive, key)),
    ]);
    const listed = given.filter(({ list }) => known.has(listId(archive, list)));
    const nameOf = entryNameIn(archive);
    const kept = yield* keptUnder(listed.map(nameOf), (part) =>
      sql`SELECT json_array(list_id, service, account, item_id) AS name, item, position, added_at, removed
        FROM watching_own_list_items
        WHERE json_array(list_id, service, account, item_id) IN ${sql.in(part)}`.pipe(
        Effect.flatMap(decodeEntries)
      )
    );
    const sorted = sortOut(
      listed,
      nameOf,
      kept,
      (each, before) =>
        before.removed === 1 ||
        (each.position === before.position &&
          (each.added_at ?? null) === before.added_at &&
          isDeepStrictEqual(each.item, before.item))
    );
    if (!dryRun) {
      for (const part of inParts(sorted.added)) {
        yield* sql`INSERT INTO watching_own_list_items ${sql.insert(
          rowsFor(part, (each) => ({
            account: accountOf(each.item),
            archive,
            item_id: each.item.id,
            list_id: listId(archive, each.list),
            removed: 0,
            service: each.item.service,
            ...entryRow(each),
          }))
        )}`;
      }
      for (const each of sorted.changed) {
        yield* sql`UPDATE watching_own_list_items SET ${sql.update(entryRow(each))}
          WHERE list_id = ${listId(archive, each.list)} AND service = ${each.item.service} AND account = ${accountOf(each.item)} AND item_id = ${each.item.id}`;
      }
    }
    return { ...countsOf(sorted), orphaned: given.length - listed.length };
  }).pipe(Effect.mapError(unavailable));
