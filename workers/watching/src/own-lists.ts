// The lists kept here and not in a service, behind the functions the layer calls as it calls any
// backend. What an archive brings onto them is in archive-lists.ts.
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { EvlogLogger, implement } from "iii-effect";

import { putBack } from "./later-store.ts";
import { isLater } from "./later-tables.ts";
import {
  addToOwnList,
  ownListItems,
  ownLists,
  removeFromOwnList,
} from "./own-lists.contracts.ts";
import { versionLive } from "./provider.ts";
import { Item, ListKind, NotOffered, ServiceFailed } from "./shapes.ts";
import { waitingOn } from "./waiting.ts";

const service = "watching";
const PAGE = 50;

const listsThere = (ids: readonly string[]) =>
  Effect.gen(function* reading() {
    const sql = yield* SqlClient.SqlClient;
    const found = yield* sql<{
      readonly id: string;
    }>`SELECT id FROM watching_own_lists WHERE id IN ${sql.in(ids)}`;
    return new Set(found.map(({ id }) => id));
  });

const ListRow = Schema.Struct({
  count: Schema.Int,
  id: Schema.String,
  kind: ListKind,
  name: Schema.String,
});
const ItemRow = Schema.Struct({
  added_at: Schema.NullOr(Schema.String),
  // The database worker parses a JSON column on some reads and not others.
  item: Schema.Union([Item, Schema.fromJsonString(Item)]),
});
const HeldRow = Schema.Struct({
  item: ItemRow.fields.item,
  removed: Schema.Finite,
});
const decodeHeld = Schema.decodeUnknownEffect(Schema.Array(HeldRow));
const decodeLists = Schema.decodeUnknownEffect(Schema.Array(ListRow));
const decodeItems = Schema.decodeUnknownEffect(Schema.Array(ItemRow));

const failed = (code: string, reason: string) =>
  new ServiceFailed({ code, reason, service });

/** What every function here does first, and how a failing database reaches the layer. */
const asked = <A, E, R>(
  account: string | undefined,
  operation: string,
  effect: Effect.Effect<A, E, R>
) =>
  Effect.gen(function* asking() {
    (yield* EvlogLogger).set({ watching: { own_lists: operation } });
    if (account !== undefined && account !== service) {
      return yield* failed(
        "account_not_found",
        `The lists kept here have no accounts but their own, ${service}.`
      );
    }
    return yield* effect.pipe(
      Effect.mapError((failure) =>
        failure instanceof ServiceFailed || failure instanceof NotOffered
          ? failure
          : failed("unavailable", "the lists kept here could not be read")
      )
    );
  });

/** A page's cursor is how many came before it. */
const offsetOf = (cursor: string | undefined) => {
  const offset = Number(cursor ?? 0);
  return Number.isSafeInteger(offset) && offset >= 0
    ? Effect.succeed(offset)
    : Effect.fail(
        failed("unexpected", "cursor is not a next_cursor of these lists")
      );
};
const paged = <A>(found: readonly A[], limit: number, offset: number) => ({
  next_cursor: found.length > limit ? String(offset + limit) : null,
  page: found.slice(0, limit),
});

const listsLive = implement(ownLists, ({ account, cursor, limit = PAGE }) =>
  asked(
    account,
    "lists",
    Effect.gen(function* listing() {
      const sql = yield* SqlClient.SqlClient;
      const offset = yield* offsetOf(cursor);
      const found =
        yield* sql`SELECT l.id, l.name, l.kind, (SELECT COUNT(*) FROM watching_own_list_items i WHERE i.list_id = l.id AND i.removed = 0) AS count
          FROM watching_own_lists l ORDER BY l.name, l.id LIMIT ${limit + 1} OFFSET ${offset}`.pipe(
          Effect.flatMap(decodeLists)
        );
      const { next_cursor, page } = paged(found, limit, offset);
      // Later and Up next count what still waits: finished things stay as lines only.
      const lists = yield* Effect.all(
        page.map((list) =>
          isLater(list.id)
            ? waitingOn(list.id).pipe(
                Effect.map(({ length: count }) => ({ ...list, count }))
              )
            : Effect.succeed(list)
        )
      );
      return {
        account: service,
        lists: lists.map((list) => ({ ...list, editable: true, service })),
        next_cursor,
      };
    })
  )
);

const needList = (list: string) =>
  Effect.flatMap(listsThere([list]), (there) =>
    there.has(list)
      ? Effect.void
      : Effect.fail(failed("not_found", "no list is kept here under that id"))
  );

const itemsLive = implement(
  ownListItems,
  ({ account, cursor, limit = PAGE, list }) =>
    asked(
      account,
      "items",
      Effect.gen(function* listing() {
        const sql = yield* SqlClient.SqlClient;
        yield* needList(list);
        const offset = yield* offsetOf(cursor);
        const found = isLater(list)
          ? (yield* waitingOn(list)).slice(offset, offset + limit + 1)
          : yield* sql`SELECT item, added_at FROM watching_own_list_items
            WHERE list_id = ${list} AND removed = 0
            ORDER BY position, service, account, item_id LIMIT ${limit + 1} OFFSET ${offset}`.pipe(
              Effect.flatMap(decodeItems)
            );
        const { next_cursor, page } = paged(found, limit, offset);
        return {
          account: service,
          entries: page.map(({ added_at, item }) =>
            added_at === null ? { item } : { added_at, item }
          ),
          next_cursor,
        };
      })
    )
);

/**
 * Takes an item off a list or puts it back on; answers whether the list has ever held it. An id
 * that several of the list's items share (of two services, or two accounts of one) changes none
 * of them unless the call says whose item it means.
 */
const setRemoved = (
  {
    item_account: itemAccount,
    item_id: itemId,
    item_service: itemService,
    list,
  }: typeof removeFromOwnList.input.Type,
  removed: 0 | 1
) =>
  Effect.gen(function* setting() {
    const sql = yield* SqlClient.SqlClient;
    yield* needList(list);
    const meant = [sql`list_id = ${list}`, sql`item_id = ${itemId}`];
    // Named by its service, an item is named whole: no account means the one that has none.
    if (itemService !== undefined) {
      meant.push(sql`service = ${itemService}`);
    }
    if (itemService !== undefined || itemAccount !== undefined) {
      meant.push(sql`account = ${itemAccount ?? ""}`);
    }
    const held =
      yield* sql`SELECT item, removed FROM watching_own_list_items WHERE ${sql.and(meant)}`.pipe(
        Effect.flatMap(decodeHeld)
      );
    if (held.length > 1 && held.some((each) => each.removed !== removed)) {
      return yield* new NotOffered({
        capability: "changing one of several items that share an id",
        reason:
          "the list holds items of more than one service or account under this id",
        route: "the item's own item_service and item_account beside the id",
        service,
      });
    }
    // A call that says whose item it means is told when there is none of theirs.
    if (held.length === 0 && meant.length > 2) {
      return yield* failed(
        "not_found",
        "the list holds no item with that id, item_service and item_account"
      );
    }
    // Put back on Later or Up next, a thing is saved again: it waits from now on.
    const [first] = held;
    if (removed === 0 && isLater(list) && first !== undefined) {
      yield* putBack(first.item, list);
      return true;
    }
    yield* sql`UPDATE watching_own_list_items SET removed = ${removed} WHERE ${sql.and(meant)}`;
    return held.length > 0;
  });

/** In one transaction, so two calls at once never cross. */
const together = <A, E, R>(change: Effect.Effect<A, E, R>) =>
  SqlClient.SqlClient.pipe(
    Effect.flatMap((sql) => sql.withTransaction(change))
  );

const removeLive = implement(removeFromOwnList, (input) =>
  asked(input.account, "remove", Effect.as(setRemoved(input, 1), {}))
);

const addLive = implement(addToOwnList, (input) =>
  asked(
    input.account,
    "add",
    Effect.flatMap(together(setRemoved(input, 0)), (held) =>
      held
        ? Effect.succeed({})
        : Effect.fail(
            new NotOffered({
              capability: "adding an item the list never held",
              reason:
                "a list kept here holds items of any service, and an id alone does not say which item it is",
              route:
                "a function that takes the whole item, as watching::later::save does for Later",
              service,
            })
          )
    )
  )
);

export const ownListsLive = [
  versionLive(service),
  listsLive,
  itemsLive,
  addLive,
  removeLive,
] as const;
