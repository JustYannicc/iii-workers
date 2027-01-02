// The library, where listening stopped, and orders: each one request through connect.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, refusing } from "person-approval";

import { PRODUCT_GROUPS, RawProduct, toLibraryItem } from "./answers.ts";
import {
  getLibraryItem,
  getPositions,
  listBookmarks,
  listLibrary,
  listOrders,
  NotOffered,
  addToCollection,
  listCollections,
  setPosition,
  addPlusTitle,
  markFinished,
  rateBook,
  describeRating,
  rating,
  removePlusTitle,
  createCollection,
  getStats,
  removeFromCollection,
} from "./contracts.ts";
import type { LibraryItem, Plan } from "./contracts.ts";
import { LAST_PAGE } from "./contracts/shapes.ts";
import { eachStore, reached } from "./reach.ts";
import type { LeftOut } from "./reach.ts";
import { at, note, service } from "./service.ts";
import type { Marketplace } from "./service.ts";
import { settings } from "./settings.ts";

/** What the library groups add to a book's: progress, whether it can still go back, origin. */
export const LIBRARY_GROUPS = `${PRODUCT_GROUPS},listening_status,percent_complete,is_finished,is_returnable,origin_asin`;

/** One book of the library, with the marketplace it is in. */
export const libraryItemOf =
  (marketplace: Marketplace) =>
  (raw: typeof RawProduct.Type): LibraryItem => ({
    ...toLibraryItem(raw),
    marketplace,
  });

/** One page of a marketplace's library as Audible keeps it, newest purchase first. */
export const libraryPage = (
  account: string | undefined,
  marketplace: Marketplace,
  size: number,
  page: number
) =>
  service
    .send({
      account,
      method: "GET",
      path: "/1.0/library",
      query: {
        image_sizes: "500",
        num_results: size,
        page,
        response_groups: LIBRARY_GROUPS,
        sort_by: "-PurchaseDate",
      },
      ...at(marketplace),
    })
    .pipe(
      service.as(Schema.Struct({ items: Schema.Array(RawProduct) })),
      Effect.map(({ items }) => items.map(libraryItemOf(marketplace)))
    );

/** Audible's pages read to fill a page of finished or unfinished books: 2,500 books at most. */
const SCAN_PAGE = 50;
const SCAN_PAGES = 50;

type Status = "all" | "finished" | "unfinished";

/** One page of one marketplace's library, only the books of a status when one is asked. */
const pageIn = (
  account: string | undefined,
  marketplace: Marketplace,
  size: number,
  wanted: number,
  status: Status
) =>
  Effect.gen(function* onePage() {
    if (status === "all") {
      const items = yield* libraryPage(account, marketplace, size, wanted);
      return { isCut: false, items };
    }
    // Audible cannot filter by finished, so its pages are read until this page of matches is
    // full or the library ends: a page of only unfinished books never hides finished ones.
    const finished = status === "finished";
    const matches: LibraryItem[] = [];
    // Until the library ends or this page is full, there may be more than was looked at.
    let isCut = true;
    for (let scan = 1; scan <= SCAN_PAGES; scan += 1) {
      const items = yield* libraryPage(account, marketplace, SCAN_PAGE, scan);
      matches.push(...items.filter((item) => item.finished === finished));
      if (items.length < SCAN_PAGE || matches.length >= wanted * size) {
        isCut = false;
        break;
      }
    }
    return {
      isCut,
      items: matches.slice((wanted - 1) * size, wanted * size),
    };
  });

/** Books of several marketplaces in one list, newest purchase first; undated ones last. */
const newestFirst = (items: readonly LibraryItem[]) =>
  items.toSorted((a, b) =>
    (b.purchased_at ?? "").localeCompare(a.purchased_at ?? "")
  );

const MARKETPLACES_AT_ONCE = 4;

/** A store left out, as the answer says it. */
const saidOf = ({ marketplace, refused }: LeftOut) => ({
  marketplace,
  reason: refused.reason,
  status: refused.status,
});

export const listLibraryLive = implement(
  listLibrary,
  ({ account, limit, marketplace, page, status }) =>
    Effect.gen(function* listing() {
      const size = limit ?? (yield* settings.get).pageSize;
      const wanted = page ?? 1;
      yield* note({ page: wanted, status: status ?? "all" });
      // Resolve the default once for discovery and every page of this listing.
      const found = yield* service.find(account);
      const { leftOut, marketplaces } =
        marketplace === undefined
          ? yield* reached(found)
          : { leftOut: [], marketplaces: [marketplace] };
      const read = yield* eachStore(
        marketplaces,
        (each) => pageIn(found.account, each, size, wanted, status ?? "all"),
        MARKETPLACES_AT_ONCE
      );
      const books = read.found.flatMap(({ value }) => value.items);
      const items = marketplaces.length === 1 ? books : newestFirst(books);
      yield* note({
        count: items.length,
        marketplaces: marketplaces.join(","),
      });
      const missing = [...leftOut, ...read.leftOut];
      // Audible does not say how many there are: a full page is the sign of more.
      const isMore = read.found.some(({ value }) => value.items.length >= size);
      const isCut =
        read.found.some(({ value }) => value.isCut) ||
        (isMore && wanted === LAST_PAGE);
      let answer: typeof listLibrary.output.Type = { items };
      if (missing.length > 0) {
        answer = { ...answer, left_out: missing.map(saidOf) };
      }
      if (isMore && wanted < LAST_PAGE) {
        answer = { ...answer, next_page: wanted + 1 };
      }
      return isCut ? { ...answer, cut_off: true } : answer;
    })
);

/** One book of the library, which refuses one that is not in it with 404. */
export const libraryBook = (
  account: string | undefined,
  marketplace: Marketplace | undefined,
  asin: string
) =>
  service
    .send({
      account,
      method: "GET",
      path: `/1.0/library/${encodeURIComponent(asin)}`,
      query: { image_sizes: "500", response_groups: LIBRARY_GROUPS },
      ...at(marketplace),
    })
    .pipe(
      service.as(Schema.Struct({ item: RawProduct })),
      Effect.map(({ item }) => libraryItemOf(marketplace ?? "us")(item))
    );

export const getLibraryItemLive = implement(
  getLibraryItem,
  ({ account, asin, marketplace }) =>
    Effect.gen(function* reading() {
      yield* note({ asin, marketplace });
      return yield* libraryBook(account, marketplace, asin);
    })
);

const LastPositions = Schema.Struct({
  asin_last_position_heard_annots: Schema.Array(
    Schema.Struct({
      asin: Schema.String,
      last_position_heard: Schema.optionalKey(
        Schema.NullOr(
          Schema.Struct({
            last_updated: Schema.optionalKey(Schema.NullOr(Schema.String)),
            position_ms: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
            status: Schema.optionalKey(Schema.NullOr(Schema.String)),
          })
        )
      ),
    })
  ),
});

/** Where listening stopped in up to 25 books of one marketplace. */
export const positionsOf = (
  account: string | undefined,
  marketplace: Marketplace | undefined,
  asins: readonly string[]
) =>
  service
    .send({
      account,
      method: "GET",
      path: "/1.0/annotations/lastpositions",
      query: { asins: asins.join(",") },
      ...at(marketplace),
    })
    .pipe(
      service.as(LastPositions),
      Effect.map(({ asin_last_position_heard_annots: rows }) => {
        const positions = rows.flatMap(({ asin, last_position_heard }) =>
          typeof last_position_heard?.position_ms === "number" &&
          last_position_heard.status !== "DoesNotExist"
            ? [
                {
                  asin,
                  position_ms: Math.round(last_position_heard.position_ms),
                  ...(typeof last_position_heard.last_updated === "string" &&
                  last_position_heard.last_updated !== ""
                    ? { updated_at: last_position_heard.last_updated }
                    : {}),
                },
              ]
            : []
        );
        const found = new Set(positions.map(({ asin }) => asin));
        const missing_positions: (typeof getPositions.output.Type.missing_positions)[number][] =
          [];
        for (const asin of new Set(asins)) {
          if (found.has(asin)) {
            continue;
          }
          const row = rows.find((each) => each.asin === asin);
          if (row === undefined) {
            missing_positions.push({ asin, reason: "not_returned" });
          } else {
            missing_positions.push({
              asin,
              reason:
                row.last_position_heard?.status === "DoesNotExist"
                  ? "not_saved"
                  : "unreadable",
            });
          }
        }
        return { missing_positions, positions };
      })
    );

export const getPositionsLive = implement(
  getPositions,
  ({ account, asins, marketplace }) =>
    Effect.gen(function* positions() {
      yield* note({ count: asins.length, marketplace });
      return yield* positionsOf(account, marketplace, asins);
    })
);

const RawOrders = Schema.Struct({
  orders: Schema.Array(
    Schema.Struct({
      date: Schema.optionalKey(Schema.NullOr(Schema.String)),
      detail_state: Schema.optionalKey(Schema.NullOr(Schema.String)),
      is_preorder: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
      items: Schema.optionalKey(
        Schema.NullOr(Schema.Array(Schema.Struct({ asin: Schema.String })))
      ),
      preorder: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
      state: Schema.optionalKey(Schema.NullOr(Schema.String)),
    })
  ),
});

/**
 * Whether an order is a pre-order still waiting. Two clients read two different states for it
 * (ORDER_PENDING_PREORDER, and a preorder flag beside ORDER_CREATED), so both count.
 */
export const isPending = (order: (typeof RawOrders.Type.orders)[number]) =>
  order.state === "ORDER_PENDING_PREORDER" ||
  ((order.preorder === true || order.is_preorder === true) &&
    !/COMPLETE|FULFILLED|CANCEL/iu.test(
      `${order.state ?? ""} ${order.detail_state ?? ""}`
    ));

/** The account's orders in one marketplace, us unless given. */
export const ordersOf = (
  account: string | undefined,
  marketplace: Marketplace | undefined
) =>
  service
    .send({ account, method: "GET", path: "/1.0/orders", ...at(marketplace) })
    .pipe(
      service.as(RawOrders),
      Effect.map(({ orders }) =>
        orders.map((order) => ({
          asins: (order.items ?? [])
            .map((item) => item.asin)
            .filter((asin) => /^[A-Z0-9]{10}$/u.test(asin)),
          marketplace: marketplace ?? ("us" as const),
          ordered_at: order.date ?? "",
          preorder: isPending(order),
          state: order.state ?? order.detail_state ?? "",
        }))
      )
    );

export const listOrdersLive = implement(
  listOrders,
  ({ account, marketplace, preorders }) =>
    Effect.gen(function* listing() {
      const orders = yield* ordersOf(account, marketplace);
      const kept =
        preorders === true ? orders.filter((order) => order.preorder) : orders;
      yield* note({ count: kept.length, preorders: preorders ?? false });
      return {
        history_window: "about the last six months" as const,
        orders: kept,
      };
    })
);

export const listBookmarksLive = implement(listBookmarks, () =>
  note({ refused: listBookmarks.plan.capability }).pipe(
    Effect.andThen(Effect.fail(new NotOffered(listBookmarks.plan)))
  )
);

/** What a write that is not built yet puts on its wide event. */
const refusedNote = (contract: { readonly plan: Plan }) => () =>
  Effect.succeed({ audible: { refused: contract.plan.capability } });

const refuse = (contract: { readonly plan: Plan }) =>
  note({ refused: contract.plan.capability }).pipe(
    Effect.andThen(Effect.fail(new NotOffered(contract.plan)))
  );

export const setPositionLive = implement(
  setPosition,
  refusing(
    setPosition,
    () => new NotOffered(setPosition.plan),
    refusedNote(setPosition)
  )
);
export const listCollectionsLive = implement(listCollections, () =>
  refuse(listCollections)
);
export const addToCollectionLive = implement(
  addToCollection,
  refusing(
    addToCollection,
    () => new NotOffered(addToCollection.plan),
    refusedNote(addToCollection)
  )
);
export const markFinishedLive = implement(
  markFinished,
  refusing(
    markFinished,
    () => new NotOffered(markFinished.plan),
    refusedNote(markFinished)
  )
);
export const rateBookLive = implement(
  rateBook,
  refusing(rateBook, () => new NotOffered(rateBook.plan), refusedNote(rateBook))
);
export const addPlusTitleLive = implement(
  addPlusTitle,
  refusing(
    addPlusTitle,
    () => new NotOffered(addPlusTitle.plan),
    refusedNote(addPlusTitle)
  )
);
export const removePlusTitleLive = implement(
  removePlusTitle,
  refusing(
    removePlusTitle,
    () => new NotOffered(removePlusTitle.plan),
    refusedNote(removePlusTitle)
  )
);
export const createCollectionLive = implement(
  createCollection,
  refusing(
    createCollection,
    () => new NotOffered(createCollection.plan),
    refusedNote(createCollection)
  )
);
export const removeFromCollectionLive = implement(
  removeFromCollection,
  refusing(
    removeFromCollection,
    () => new NotOffered(removeFromCollection.plan),
    refusedNote(removeFromCollection)
  )
);
export const getStatsLive = implement(getStats, () => refuse(getStats));

export const describeRatingLive = implementDescription(
  describeRating,
  rating.line
);
