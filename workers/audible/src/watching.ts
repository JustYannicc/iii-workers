// Audible behind the `watching` layer, so that books stand in the same lists and the same history
// as what a person watches. One account reaches several marketplaces and each has its own library,
// so an id here is the marketplace and the title's ASIN, such as de/B000000001.
import { Clock, Effect } from "effect";
import type { Types } from "effect";
import { implement } from "iii-effect";
import { refusing } from "person-approval";
import {
  NotOffered,
  providerFailures,
  ServiceFailed,
  versionLive,
} from "watching/backend";
import type {
  Item,
  List,
  Play,
  Progress,
  Subscription,
} from "watching/backend";

import { FINISHED_PLAN, POSITION_PLAN } from "./contracts.ts";
import type { Book, LibraryItem } from "./contracts.ts";
import {
  watchingAddToList,
  watchingHistory,
  watchingListItems,
  watchingLists,
  watchingProgress,
  watchingReleases,
  watchingRemoveFromList,
  watchingSetProgress,
  watchingSetWatched,
  watchingSubscriptions,
} from "./contracts/watching.ts";
import { libraryBook, libraryPage, positionsOf } from "./library.ts";
import { membershipIn } from "./membership.ts";
import { isUnknownThere, reached } from "./reach.ts";
import type { LeftOut } from "./reach.ts";
import { MARKETPLACES, note, service, STORES } from "./service.ts";
import type { Marketplace } from "./service.ts";
import { putOnWishlist, takeOffWishlist, wishlistPage } from "./store.ts";

const audible = "audible";
const failures = providerFailures(audible);

const failed = (code: string, reason: string) =>
  new ServiceFailed({ code, reason, service: audible });

const isMarketplace = (value: string | undefined): value is Marketplace =>
  MARKETPLACES.some((each) => each === value);

/** Each marketplace's website: www.audible.de beside api.audible.de. */
const SITES = new Map(
  Object.entries(STORES).map(([host, marketplace]) => [
    marketplace,
    `https://${host.replace(/^api\./u, "www.")}`,
  ])
);
const siteOf = (marketplace: Marketplace) =>
  SITES.get(marketplace) ?? "https://www.audible.com";

const idOf = (marketplace: Marketplace, asin: string) =>
  `${marketplace}/${asin}`;

/** The marketplace and ASIN of an id this worker gave. */
const titleOf = (id: string) =>
  Effect.gen(function* reading() {
    const [marketplace, asin = ""] = id.split("/");
    if (!isMarketplace(marketplace) || !/^[A-Z0-9]{10}$/u.test(asin)) {
      return yield* failed(
        "not_found",
        "no title of Audible goes by that id; one is a marketplace and an ASIN, such as de/B000000001"
      );
    }
    return { asin, marketplace };
  });

/** Audible's own times name no zone and are UTC: 2026-12-07 05:06:00.000. */
const instantOf = (time: string | undefined) => {
  if (time === undefined) {
    return;
  }
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/u.test(time)
    ? time
    : `${time.replace(" ", "T")}Z`;
  const ms = Date.parse(zoned);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
};

const itemOf = (
  book: Book & { readonly marketplace: Marketplace },
  account: string
): Item => {
  const item: Types.Mutable<Item> = {
    account,
    external_ids: { asin: book.asin },
    id: idOf(book.marketplace, book.asin),
    kind: "audiobook",
    plays_in: "Audible",
    service: audible,
    title: book.title,
    url: `${siteOf(book.marketplace)}/pd/${book.asin}`,
  };
  if (book.authors.length > 0) {
    item.channel = { name: book.authors.join(", ") };
  }
  if (book.runtime_minutes !== undefined) {
    item.duration_seconds = book.runtime_minutes * 60;
  }
  const released = instantOf(book.release_date);
  if (released !== undefined) {
    item.published_at = released;
    item.released_at = released;
  }
  if (book.cover_url !== undefined) {
    item.thumbnail = book.cover_url;
  }
  const [series] = book.series;
  if (series !== undefined) {
    const { position = "", title } = series;
    item.show = /^\d+$/u.test(position)
      ? { episode: Number(position), title }
      : { title };
  }
  return item;
};

/**
 * What is missing, for the layer's answer: stores that refused to be looked at, and, when reading
 * goes on, stores that were not among those it began with.
 */
const missingOf = (
  leftOut: readonly LeftOut[],
  late: readonly Marketplace[] = []
) => {
  const reasons: string[] = [];
  if (leftOut.length > 0) {
    const stores = leftOut.map(
      ({ marketplace, refused }) => `${marketplace} (${refused.status})`
    );
    reasons.push(
      `what is in these Audible stores is missing, since they refused to be read: ${stores.join(", ")}`
    );
  }
  if (late.length > 0) {
    reasons.push(
      `these Audible stores were not among those this reading began with, so read again from the start for what is in them: ${late.join(", ")}`
    );
  }
  return reasons.length === 0
    ? {}
    : { incomplete: { code: "refused", reason: reasons.join("; ") } };
};

/** The account a call is for, with the marketplaces it reaches and the stores left out. */
const whose = (account: string | undefined) =>
  Effect.gen(function* finding() {
    const found = yield* service.find(account);
    const { leftOut, marketplaces } = yield* reached(found);
    return {
      account: found.account,
      leftOut,
      markets: marketplaces,
      // Its name can change, and its id does not.
      owner: found.account_id ?? found.account,
    };
  });

/**
 * Where reading goes on: a marketplace, a page there, and the last title on it that is done with.
 * A title and no count: one added or taken away between two calls moves every other.
 */
interface Place {
  readonly after: string | undefined;
  readonly market: Marketplace;
  readonly page: number;
}

/** One reading: the marketplaces it began with, which its cursor keeps, and where it stands. */
interface Reading {
  readonly markets: readonly Marketplace[];
  readonly place: Place | undefined;
}
const notOfThese = () =>
  failed("unexpected", "cursor is not a next_cursor of these");

/** The reading a cursor goes on with: which stores are reached can change between two calls. */
const readingOf = (cursor: string) => {
  const [market, number, after = "", began = ""] = cursor.split(":");
  const page = Number(number);
  const markets = began.split(",").filter(isMarketplace);
  return isMarketplace(market) &&
    markets.includes(market) &&
    Number.isSafeInteger(page) &&
    page > 0
    ? Effect.succeed<Reading>({
        markets,
        place: { after: after === "" ? undefined : after, market, page },
      })
    : Effect.fail(notOfThese());
};

const PAGE = 50;
/** After this long no further page is begun: the layer waits a little longer for the last one. */
const READING_MS = 8000;

/** A marketplace from its first page on. */
const firstOf = (market: Marketplace | undefined): Place | undefined =>
  market === undefined ? undefined : { after: undefined, market, page: 1 };

/** A reading of every store the account reaches, or the one a cursor goes on with. */
const readingAcross = (
  { leftOut, markets }: Effect.Success<ReturnType<typeof whose>>,
  cursor: string | undefined
) =>
  cursor === undefined
    ? Effect.succeed({
        missing: missingOf(leftOut),
        reading: { markets, place: firstOf(markets[0]) },
      })
    : Effect.map(readingOf(cursor), (reading) => ({
        missing: missingOf(
          leftOut.filter(
            ({ marketplace }) => !reading.markets.includes(marketplace)
          ),
          markets.filter((market) => !reading.markets.includes(market))
        ),
        reading,
      }));

/** A title on a page as it is read: what it gives, or that it was not asked for or has no time. */
interface Row<A> {
  readonly asin: string;
  readonly gives: A | "other" | "undated";
}

/** The rows of a page that come after the last one done with, which has to be there still. */
const rowsAfter = <A>(rows: readonly Row<A>[], after: string | undefined) => {
  if (after === undefined) {
    return Effect.succeed(rows);
  }
  const last = rows.findIndex(({ asin }) => asin === after);
  return last === -1
    ? Effect.fail(
        failed(
          "unexpected",
          "the titles at Audible changed while they were read, so start again without a cursor"
        )
      )
    : Effect.succeed(rows.slice(last + 1));
};

/**
 * Reads page after page, one marketplace after the other, until `limit` things were found or the
 * time is up. The cursor says where to read on, also in the middle of a page.
 */
const walk = <A extends object, E, R>(
  { markets, place: from }: Reading,
  {
    limit = PAGE,
    size,
  }: {
    readonly limit?: number | undefined;
    readonly size: number;
  },
  read: (
    market: Marketplace,
    page: number
  ) => Effect.Effect<readonly Row<A>[], E, R>
) =>
  Effect.gen(function* walking() {
    const startMs = yield* Clock.currentTimeMillis;
    let place = from;
    // Where the next call goes on: on the page last read, whose end is known by its last title.
    let goesOn = from;
    let isMoved = false;
    const found: A[] = [];
    let undated = 0;
    while (place !== undefined && found.length < limit) {
      const { after, market, page }: Place = place;
      const rows = yield* read(market, page);
      const left = yield* rowsAfter(rows, after);
      let last = after;
      let done = 0;
      for (const { asin, gives } of left) {
        if (gives === "undated") {
          undated += 1;
        } else if (gives !== "other") {
          if (found.length === limit) {
            break;
          }
          found.push(gives);
        }
        last = asin;
        done += 1;
      }
      if (done < left.length) {
        place = { after: last, market, page };
        goesOn = place;
      } else if (rows.length === size) {
        place = { after: undefined, market, page: page + 1 };
        goesOn = { after: last, market, page };
      } else {
        place = firstOf(markets[markets.indexOf(market) + 1]);
        goesOn = place;
        isMoved = true;
      }
      isMoved ||= done > 0;
      // Never the place it was given: a page that held nothing more is no step.
      if (isMoved && (yield* Clock.currentTimeMillis) - startMs > READING_MS) {
        break;
      }
    }
    return {
      found,
      next_cursor:
        goesOn === undefined
          ? null
          : `${goesOn.market}:${goesOn.page}:${goesOn.after ?? ""}:${markets.join(",")}`,
      undated,
    };
  });

const WISHLIST = "wishlist/";
const BEGUN = "begun";

const isBegun = ({ finished, percent_complete: percent = 0 }: LibraryItem) =>
  !finished && percent > 0;

const listsLive = implement(watchingLists, ({ account }) =>
  failures(
    Effect.gen(function* listing() {
      const { account: used, leftOut, markets } = yield* whose(account);
      const wishlists = markets.map((market): List => ({
        account: used,
        editable: true,
        id: `${WISHLIST}${market}`,
        kind: "watchlist",
        name:
          markets.length === 1
            ? "Audible wishlist"
            : `Audible wishlist (${market})`,
        service: audible,
        url: `${siteOf(market)}/wl`,
      }));
      const begun: List = {
        account: used,
        editable: false,
        id: BEGUN,
        kind: "continue",
        name: "Books begun",
        service: audible,
      };
      return {
        ...missingOf(leftOut),
        account: used,
        lists: [...wishlists, begun],
        next_cursor: null,
      };
    })
  )
);

/** The marketplace whose wishlist a list's id names. */
const wishlistOf = (list: string) => {
  const market = list.startsWith(WISHLIST)
    ? list.slice(WISHLIST.length)
    : undefined;
  return isMarketplace(market)
    ? Effect.succeed(market)
    : Effect.fail(
        failed("not_found", `Audible has no list ${JSON.stringify(list)} here`)
      );
};

const listItemsLive = implement(
  watchingListItems,
  ({ account, cursor, limit, list }) =>
    failures(
      Effect.gen(function* listing() {
        yield* note({ list });
        if (list === BEGUN) {
          const who = yield* whose(account);
          const { account: used } = who;
          const { missing, reading } = yield* readingAcross(who, cursor);
          const { found, next_cursor } = yield* walk(
            reading,
            { limit, size: PAGE },
            (market, page) =>
              Effect.map(libraryPage(used, market, PAGE, page), (books) =>
                books.map((book): Row<LibraryItem> => ({
                  asin: book.asin,
                  gives: isBegun(book) ? book : "other",
                }))
              )
          );
          return {
            ...missing,
            account: used,
            entries: found.map((book) => ({ item: itemOf(book, used) })),
            next_cursor,
          };
        }
        const market = yield* wishlistOf(list);
        const reading =
          cursor === undefined
            ? { markets: [market], place: firstOf(market) }
            : yield* readingOf(cursor);
        if (reading.markets.join(",") !== market) {
          return yield* notOfThese();
        }
        const { account: used } = yield* service.find(account);
        const { found, next_cursor } = yield* walk(
          reading,
          { limit, size: PAGE },
          (_, page) =>
            Effect.map(wishlistPage(used, market, PAGE, page), ({ items }) =>
              items.map((book) => ({ asin: book.asin, gives: book }))
            )
        );
        return {
          account: used,
          entries: found.map((book) => ({ item: itemOf(book, used) })),
          next_cursor,
        };
      })
    )
);

/** The title a change of a wishlist names, which has to be of that wishlist's marketplace. */
const wished = (list: string, id: string) =>
  Effect.gen(function* checking() {
    const market = yield* wishlistOf(list);
    const { asin, marketplace } = yield* titleOf(id);
    if (marketplace !== market) {
      return yield* failed(
        "refused",
        `that title is one of the marketplace ${marketplace}, and this is the wishlist of ${market}`
      );
    }
    yield* note({ asin, marketplace });
    return { asin, market };
  });

const addToListLive = implement(
  watchingAddToList,
  ({ account, item_id: id, list }) =>
    failures(
      Effect.gen(function* adding() {
        const { asin, market } = yield* wished(list, id);
        yield* putOnWishlist(account, market, asin);
        return {};
      })
    )
);

const removeFromListLive = implement(
  watchingRemoveFromList,
  ({ account, item_id: id, list }) =>
    failures(
      Effect.gen(function* removing() {
        const { asin, market } = yield* wished(list, id);
        yield* takeOffWishlist(account, market, asin);
        return {};
      })
    )
);

const MARKETS_AT_ONCE = 4;

/** The plan in one marketplace; one that does not know the account has none. */
const planIn = (account: string, market: Marketplace) =>
  membershipIn(account, market).pipe(
    Effect.catchTag("ServiceRefused", (refused) =>
      isUnknownThere(refused)
        ? Effect.as(note({ [`refused_${market}`]: refused.status }), null)
        : Effect.fail(refused)
    )
  );

const subscriptionsLive = implement(watchingSubscriptions, ({ account }) =>
  failures(
    Effect.gen(function* listing() {
      const { account: used, leftOut, markets } = yield* whose(account);
      const plans = yield* Effect.forEach(
        markets,
        (market) =>
          Effect.map(planIn(used, market), (membership) =>
            membership === null ||
            /^(?:cancel|expire|inactive)/iu.test(membership.status)
              ? []
              : [
                  {
                    account: used,
                    id: `membership/${market}`,
                    kind: "membership",
                    name: "Audible",
                    paid: true,
                    service: audible,
                    tier: membership.plan,
                    url: `${siteOf(market)}/account`,
                  } satisfies Subscription,
                ]
          ),
        { concurrency: MARKETS_AT_ONCE }
      );
      return {
        ...missingOf(leftOut),
        account: used,
        next_cursor: null,
        subscriptions: plans.flat(),
      };
    })
  )
);

/** How many books Audible says the position of at once. */
const POSITIONS = 25;
const BOOKS_AT_ONCE = 4;

interface Stopped {
  readonly at: string | undefined;
  readonly seconds: number;
}

/** Where the person stopped in books of one marketplace, by ASIN. */
const stoppedIn = (
  account: string,
  market: Marketplace,
  asins: readonly string[]
) =>
  asins.length === 0
    ? Effect.succeed(new Map<string, Stopped>())
    : Effect.map(
        positionsOf(account, market, asins),
        ({ positions }) =>
          new Map<string, Stopped>(
            positions.map(({ asin, position_ms: ms, updated_at: at }) => [
              asin,
              { at: instantOf(at), seconds: Math.round(ms / 1000) },
            ])
          )
      );

/** Where the person is in one book, by what the library and its last position say. */
const progressOf = (
  id: string,
  account: string,
  book: LibraryItem | undefined,
  stopped: Stopped | undefined
): Progress[] => {
  if (stopped === undefined && book?.finished !== true) {
    return [];
  }
  const progress: Types.Mutable<Progress> = {
    account,
    finished: book?.finished ?? false,
    item_id: id,
    position_seconds: stopped?.seconds ?? 0,
    service: audible,
  };
  if (book?.runtime_minutes !== undefined) {
    progress.duration_seconds = book.runtime_minutes * 60;
  }
  if (stopped?.at !== undefined) {
    progress.updated_at = stopped.at;
  }
  return [progress];
};

/** A book of the library; none for one given back or a loan that ended. */
const ownBook = (account: string, market: Marketplace, asin: string) =>
  libraryBook(account, market, asin).pipe(
    Effect.catchTag("ServiceRefused", (refused) =>
      refused.status === 404 ? Effect.succeed(undefined) : Effect.fail(refused)
    )
  );

const progressLive = implement(watchingProgress, ({ account, item_ids: ids }) =>
  failures(
    Effect.gen(function* reading() {
      const { account: used } = yield* service.find(account);
      const titles = yield* Effect.forEach([...new Set(ids)], (id) =>
        titleOf(id).pipe(Effect.map((title) => ({ ...title, id })))
      );
      const parts = [
        ...Map.groupBy(titles, ({ marketplace }) => marketplace),
      ].flatMap(([market, inMarket]) =>
        Array.from(
          { length: Math.ceil(inMarket.length / POSITIONS) },
          (_, part) => ({
            market,
            titles: inMarket.slice(part * POSITIONS, (part + 1) * POSITIONS),
          })
        )
      );
      const progress = yield* Effect.forEach(
        parts,
        ({ market, titles: some }) =>
          Effect.gen(function* readingPart() {
            const stopped = yield* stoppedIn(
              used,
              market,
              some.map(({ asin }) => asin)
            );
            const read = yield* Effect.forEach(
              some,
              ({ asin }) => ownBook(used, market, asin),
              { concurrency: BOOKS_AT_ONCE }
            );
            return some.flatMap(({ asin, id }, at) =>
              progressOf(id, used, read[at], stopped.get(asin))
            );
          }),
        { concurrency: 1 }
      );
      return { account: used, progress: progress.flat() };
    })
  )
);

const isHeard = (book: LibraryItem) => book.finished || isBegun(book);

/** One page of the library as plays: Audible asks for the positions of 25 books at most. */
const playsOf = (
  { account, owner }: { readonly account: string; readonly owner: string },
  market: Marketplace,
  page: number,
  sinceMs: number
) =>
  Effect.gen(function* reading() {
    const books = yield* libraryPage(account, market, POSITIONS, page);
    const stopped = yield* stoppedIn(
      account,
      market,
      books.filter(isHeard).map(({ asin }) => asin)
    );
    const givenBy = (book: LibraryItem): Row<Play>["gives"] => {
      if (!isHeard(book)) {
        return "other";
      }
      const last = stopped.get(book.asin);
      // Without a time nobody can say when it was heard.
      if (last?.at === undefined) {
        return "undated";
      }
      if (Date.parse(last.at) < sinceMs) {
        return "other";
      }
      const play: Play = {
        at: last.at,
        // Said either way: Audible knows it, and a book begun again is a play of its own.
        finished: book.finished,
        item: itemOf(book, account),
        // One per book, so a later look moves the same play on.
        key: `last-position:${idOf(market, book.asin)}`,
        position_seconds: last.seconds,
        // Two accounts that hear one book are two listeners, and their plays never become one.
        viewer: owner,
      };
      return play;
    };
    return books.map((book): Row<Play> => ({
      asin: book.asin,
      gives: givenBy(book),
    }));
  });

const historyLive = implement(
  watchingHistory,
  ({ account, cursor, limit, since }) =>
    failures(
      Effect.gen(function* playsRead() {
        const who = yield* whose(account);
        const { account: used, owner } = who;
        const { missing, reading } = yield* readingAcross(who, cursor);
        const sinceMs = since === undefined ? 0 : Date.parse(since);
        const { found, next_cursor, undated } = yield* walk(
          reading,
          { limit, size: POSITIONS },
          (market, page) =>
            playsOf({ account: used, owner }, market, page, sinceMs)
        );
        yield* note({ undated });
        return {
          ...missing,
          account: used,
          next_cursor,
          plays: found,
          skipped: undated,
        };
      })
    )
);

const offersNot = (
  capability: string,
  { reason, route }: { readonly reason: string; readonly route: string }
) => new NotOffered({ capability, reason, route, service: audible });

const releasesLive = implement(watchingReleases, () =>
  Effect.fail(
    offersNot("what came out from authors and series the person follows", {
      reason:
        "this worker does not read whom the person follows on Audible; their pre-orders are audible::orders::list",
      route: "the app's own list of them, which no client documents yet",
    })
  )
);

/** What the watching layer calls. */
export const watchingLive = [
  versionLive(audible),
  listsLive,
  listItemsLive,
  addToListLive,
  removeFromListLive,
  subscriptionsLive,
  releasesLive,
  progressLive,
  implement(
    watchingSetProgress,
    refusing(watchingSetProgress, () =>
      offersNot("setting where listening stopped", POSITION_PLAN)
    )
  ),
  implement(
    watchingSetWatched,
    refusing(watchingSetWatched, () =>
      offersNot("marking a book finished", FINISHED_PLAN)
    )
  ),
  historyLive,
] as const;
