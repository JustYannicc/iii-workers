// The check behind the events: every `checkEveryMinutes`, read each watched account's library,
// pending pre-orders and wishlist in every marketplace it reaches (src/reach.ts), compare with
// what the last check saw there (kept in iii's state), and raise an event per change. The first
// check of a marketplace only records what is there, so turning the worker on, or an account
// reaching a marketplace it did not before, raises nothing for books bought long ago. A raise that fails stays due in
// that record and is raised again at the next check (src/raises.ts says how far). A store that refuses is
// left out of that check, and what was seen there stays as it was, so the next one that reads it finds all
// that changed since.
import { ServiceUnavailable } from "connect/service";
import { Clock, Effect, Option, Predicate, Result, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import {
  EvlogLogger,
  failureName,
  implement,
  raise,
  sayingChanges,
  sayOnChange,
} from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";
import { cronForInterval, schedule } from "iii-effect-adapters/schedule";

import { toLibraryItem, toProduct } from "./answers.ts";
import type { RawProduct } from "./answers.ts";
import { onPreorderArrived, onPurchase, onWishlistSale } from "./contracts.ts";
import type { Money } from "./contracts.ts";
import { look } from "./look.ts";
import { raiseEach } from "./raises.ts";
import type { Counted, Due, Raising } from "./raises.ts";
import { eachStore, reached } from "./reach.ts";
import { note, service } from "./service.ts";
import type { Marketplace } from "./service.ts";
import { settings } from "./settings.ts";

export const SCOPE = "audible.watch";

/** What one check saw of an account in one marketplace. */
// oxlint-disable-next-line no-redeclare -- a schema and its type share a name, as Effect schemas do.
const Seen = Schema.Struct({
  checked_at: Schema.String,
  library: Schema.Array(Schema.String),
  preorders: Schema.Array(Schema.String),
  /** Each wishlist title's lowest price, as `amount currency`. */
  wishlist: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
  /** Events a raise could not get out, by `purchase/<marketplace>/<asin>`, `arrived/…` or `sale/…`, with their tries. */
  due: Schema.optionalKey(Schema.Record(Schema.String, Schema.Int)),
});
type Seen = typeof Seen.Type;
const SeenJson = Schema.fromJsonString(Seen);

const priceText = (money: Money | null) =>
  money ? `${money.amount} ${money.currency}` : null;
const priceOf = (text: string | null | undefined): Money | null => {
  const [amount, currency] = (text ?? "").split(" ");
  return amount !== undefined &&
    amount !== "" &&
    currency !== undefined &&
    currency !== ""
    ? { amount: Number(amount), currency }
    : null;
};

type Raw = typeof RawProduct.Type;

/** Where an event is about: the account by its name in connect, and the marketplace. */
interface Where {
  readonly label: string;
  readonly marketplace: Marketplace;
}

/** Each new book's purchase, and its arrival when it was a pre-order; and those still due. */
const booksToRaise = (
  { label, marketplace }: Where,
  items: readonly Raw[],
  before: Seen,
  due: Due
): Raising[] => {
  const had = new Set(before.library);
  const waiting = new Set(before.preorders);
  return items.flatMap((item) => {
    const book = toLibraryItem(item);
    const isNew = !had.has(book.asin);
    const about = {
      account: label,
      asin: book.asin,
      authors: book.authors,
      marketplace,
      title: book.title,
    };
    const purchase: Raising = {
      counts: "purchases",
      key: `purchase/${marketplace}/${book.asin}`,
      event: onPurchase,
      send: raise(onPurchase, {
        ...about,
        kind: book.kind,
        ...(book.purchased_at !== undefined && book.purchased_at !== ""
          ? { purchased_at: book.purchased_at }
          : {}),
      }).pipe(Effect.asVoid),
    };
    const arrival: Raising = {
      counts: "arrived",
      key: `arrived/${marketplace}/${book.asin}`,
      event: onPreorderArrived,
      send: raise(onPreorderArrived, {
        ...about,
        ...(book.release_date !== undefined && book.release_date !== ""
          ? { release_date: book.release_date }
          : {}),
      }).pipe(Effect.asVoid),
    };
    return [
      ...(isNew || purchase.key in due ? [purchase] : []),
      ...((isNew && waiting.has(book.asin)) || arrival.key in due
        ? [arrival]
        : []),
    ];
  });
};

/**
 * Each wishlist title on sale and cheaper than at the last check. A sale still due was not
 * recorded at its new price, so it is found again here while it still applies.
 */
const salesToRaise = (
  { label, marketplace }: Where,
  wished: readonly Raw[],
  before: Seen
): Raising[] =>
  wished.flatMap((item) => {
    const book = toProduct(item);
    const { price } = book;
    const was = priceOf(before.wishlist[item.asin]);
    const lowest = price?.lowest ?? null;
    const cheaper =
      lowest !== null &&
      price?.on_sale === true &&
      (was === null ||
        (was.currency === lowest.currency && lowest.amount < was.amount));
    return cheaper
      ? [
          {
            counts: "sales" as const,
            key: `sale/${marketplace}/${book.asin}`,
            event: onWishlistSale,
            send: raise(onWishlistSale, {
              account: label,
              asin: book.asin,
              authors: book.authors,
              list: price.list,
              marketplace,
              price: lowest,
              title: book.title,
              was,
            }).pipe(Effect.asVoid),
          },
        ]
      : [];
  });

/**
 * Check one marketplace of an account; raise what changed since the last check there, and what an
 * earlier check could not raise. What it saw is recorded whatever the raises answer; a raise that
 * failed stays in `due`.
 */
const checkMarketplace = (accountId: string, where: Where) =>
  Effect.gen(function* check() {
    const { label, marketplace } = where;
    const store = yield* KeyValueStore.KeyValueStore;
    const key = `seen/id/${accountId}/${marketplace}`;
    const before = yield* store
      .get(key)
      .pipe(
        Effect.map((value) =>
          value === undefined
            ? undefined
            : Schema.decodeUnknownSync(SeenJson)(value)
        )
      );
    const { items, preorders, wished } = yield* look(label, marketplace);
    const now: Seen = {
      checked_at: new Date().toISOString(),
      library: items.map((item) => item.asin),
      preorders,
      wishlist: Object.fromEntries(
        wished.map((item) => [
          item.asin,
          priceText(toProduct(item).price?.lowest ?? null),
        ])
      ),
    };
    if (before === undefined) {
      yield* store.set(key, Schema.encodeSync(SeenJson)(now));
      yield* note({ [`first_${marketplace}`]: true });
      return { arrived: 0, purchases: 0, sales: 0 };
    }
    const { eventAttempts } = yield* settings.get;
    const outcome = yield* raiseEach(
      [
        ...booksToRaise(where, items, before, before.due ?? {}),
        ...salesToRaise(where, wished, before),
      ],
      before.due ?? {},
      eventAttempts
    );
    yield* store.set(
      key,
      Schema.encodeSync(SeenJson)(
        withDue(now, before, outcome.due, marketplace)
      )
    );
    yield* note({ [`due_${marketplace}`]: Object.keys(outcome.due).length });
    return outcome.raised;
  });

/** What a check of an account raised, over every marketplace it reaches. */
const sum = (counts: readonly Record<Counted, number>[]) => {
  const total: Record<Counted, number> = { arrived: 0, purchases: 0, sales: 0 };
  for (const each of counts) {
    total.arrived += each.arrived;
    total.purchases += each.purchases;
    total.sales += each.sales;
  }
  return total;
};

/** Check one account in every marketplace it reaches, one marketplace after another. */
export const checkAccount = (name: string) =>
  Effect.gen(function* check() {
    const account = name === "" ? undefined : name;
    const found = yield* service.find(account);
    const { account: label, account_id: id } = found;
    if (id === undefined || id === "") {
      return yield* new ServiceUnavailable({
        reason: "Connect gave no account ID for the library check",
        service: service.id,
      });
    }
    const { marketplaces } = yield* reached(found);
    const checked = yield* eachStore(
      marketplaces,
      (marketplace) => checkMarketplace(id, { label, marketplace }),
      1
    );
    const raised = sum(checked.found.map(({ value }) => value));
    yield* note({
      account: label,
      marketplaces: marketplaces.join(","),
      ...raised,
    });
    return raised;
  });

/**
 * What a check records: what it saw, and what is still due. A sale still due keeps the price it
 * is measured from, so the next check finds it cheaper again while it is.
 */
const withDue = (
  now: Seen,
  before: Seen,
  due: Due,
  marketplace: Marketplace
): Seen => ({
  ...now,
  due,
  wishlist: Object.fromEntries(
    Object.entries(now.wishlist).map(([asin, price]) => [
      asin,
      `sale/${marketplace}/${asin}` in due
        ? (before.wishlist[asin] ?? null)
        : price,
    ])
  ),
});

const Checked = Schema.Struct({ checked_at: Schema.String });
const CheckedJson = Schema.fromJsonString(Checked);

/** When the last check ran; 0 when none did, or when what is kept cannot be read as a time. */
const lastChecked = (kept: string | undefined) => {
  if (kept === undefined) {
    return Effect.succeed(0);
  }
  const at = Schema.decodeUnknownOption(CheckedJson)(kept).pipe(
    Option.map(({ checked_at }) => Date.parse(checked_at)),
    Option.filter((time) => !Number.isNaN(time))
  );
  // Said once: the check that follows writes a value that can be read.
  return Option.isSome(at)
    ? Effect.succeed(at.value)
    : Effect.logWarning(
        "when the last check ran could not be read: checking now"
      ).pipe(Effect.as(0));
};

/**
 * Why no account can be looked at now, if none can: connect does not answer, or does not have this
 * worker's service, which it learns when the worker starts. What is wrong with one account is no such
 * reason.
 */
const whyNotReady = service.find().pipe(
  Effect.as(Option.none<string>()),
  Effect.catchTag("ServiceUnavailable", () =>
    Effect.succeed(Option.some("connect does not answer"))
  ),
  Effect.orElseSucceed(() => Option.none<string>()),
  // The kit makes it a defect: a call of a person's cannot do anything about it either.
  Effect.catchDefect((defect) =>
    Predicate.isTagged(defect, "UnknownService")
      ? Effect.succeed(Option.some("connect does not have the service"))
      : Effect.die(defect)
  )
);

/**
 * The schedule fires every five minutes; the check itself runs when `checkEveryMinutes` has
 * passed since the last one, so the interval is a setting that changes without a restart. While
 * connect is not ready no check begins, so the next tick asks again instead of an interval later.
 */
export const watch = schedule(
  {
    cron: Result.getOrThrow(cronForInterval("5 minutes")),
    description:
      "Checks the watched Audible accounts for new books, released pre-orders and wishlist sales, and raises audible::on-purchase, on-preorder-arrived and on-wishlist-sale.",
    id: "audible::watch",
  },
  () =>
    Effect.gen(function* tick() {
      const log = yield* EvlogLogger;
      const { checkEveryMinutes, watchAccounts } = yield* settings.get;
      if (checkEveryMinutes === 0) {
        log.set({ audible: { skipped: "off" } });
        return;
      }
      const store = yield* KeyValueStore.KeyValueStore;
      const lastAt = yield* lastChecked(yield* store.get("checked"));
      const nowAt = yield* Clock.currentTimeMillis;
      if (nowAt - lastAt < checkEveryMinutes * 60_000 - 30_000) {
        log.set({ audible: { skipped: "not due" } });
        return;
      }
      const notReady = yield* whyNotReady;
      yield* sayOnChange(
        "Looking for Audible's accounts",
        Option.getOrUndefined(notReady)
      );
      if (Option.isSome(notReady)) {
        log.set({ audible: { skipped: notReady.value } });
        return;
      }
      yield* store.set(
        "checked",
        Schema.encodeSync(CheckedJson)({
          checked_at: new Date(nowAt).toISOString(),
        })
      );
      const names = watchAccounts.length === 0 ? [""] : watchAccounts;
      // One account failing (signed out, Audible away) is said once and on every wide event; the
      // others are still checked.
      yield* Effect.forEach(
        names,
        (name) =>
          checkAccount(name).pipe(
            sayingChanges(
              `Checking ${name === "" ? "Audible's default account" : `the Audible account ${name}`}`
            ),
            Effect.catch((error) =>
              Effect.sync(() => {
                log.set({
                  audible: {
                    [`failed_${name || "default"}`]: failureName(error),
                  },
                });
              })
            )
          ),
        { discard: true }
      );
    }).pipe(Effect.provide(keyValueStore({ scope: SCOPE })))
);

// The events are raised by calling them: these are what an observer is handed.
export const onPurchaseLive = implement(onPurchase, (event) =>
  Effect.succeed(event)
);
export const onPreorderArrivedLive = implement(onPreorderArrived, (event) =>
  Effect.succeed(event)
);
export const onWishlistSaleLive = implement(onWishlistSale, (event) =>
  Effect.succeed(event)
);
