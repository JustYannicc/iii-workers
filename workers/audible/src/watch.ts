// The check behind the events: every `checkEveryMinutes`, read each watched account's library,
// pending pre-orders and wishlist, compare with what the last check saw (kept in iii's state),
// and raise an event per change. The first check of an account only records what is there, so
// turning the worker on raises nothing for books bought long ago. A raise that fails stays due in
// that record and is raised again at the next check (src/raises.ts says how far).
import { Clock, Effect, Result, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { CurrentInvocation, EvlogLogger, implement, raise } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";
import { cronForInterval, schedule } from "iii-effect-adapters/schedule";

import { toLibraryItem, toProduct } from "./answers.ts";
import type { RawProduct } from "./answers.ts";
import { onPreorderArrived, onPurchase, onWishlistSale } from "./contracts.ts";
import type { Money } from "./contracts.ts";
import { look } from "./look.ts";
import { raiseEach } from "./raises.ts";
import type { Due, Raising } from "./raises.ts";
import { note, service } from "./service.ts";
import { settings } from "./settings.ts";

export const SCOPE = "audible.watch";

/** What one check saw of an account. */
// oxlint-disable-next-line no-redeclare -- a schema and its type share a name, as Effect schemas do.
const Seen = Schema.Struct({
  checked_at: Schema.String,
  library: Schema.Array(Schema.String),
  preorders: Schema.Array(Schema.String),
  /** Each wishlist title's lowest price, as `amount currency`. */
  wishlist: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
  /** Events a raise could not get out, by `purchase/<asin>`, `arrived/<asin>` or `sale/<asin>`, with their tries. */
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

/** Each new book's purchase, and its arrival when it was a pre-order; and those still due. */
const booksToRaise = (
  label: string,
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
      title: book.title,
    };
    const purchase: Raising = {
      counts: "purchases",
      key: `purchase/${book.asin}`,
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
      key: `arrived/${book.asin}`,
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
  label: string,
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
            key: `sale/${book.asin}`,
            send: raise(onWishlistSale, {
              account: label,
              asin: book.asin,
              authors: book.authors,
              list: price.list,
              price: lowest,
              title: book.title,
              was,
            }).pipe(Effect.asVoid),
          },
        ]
      : [];
  });

/**
 * Check one account; raise what changed since the last check, and what an earlier check could not
 * raise. What it saw is recorded whatever the raises answer; a raise that failed stays in `due`.
 */
export const checkAccount = (name: string) =>
  Effect.gen(function* check() {
    const account = name === "" ? undefined : name;
    const found = yield* service.find(account);
    const label = found.account;
    const store = yield* KeyValueStore.KeyValueStore;
    const key = `seen/${label}`;
    const before = yield* store
      .get(key)
      .pipe(
        Effect.map((value) =>
          value === undefined
            ? undefined
            : Schema.decodeUnknownSync(SeenJson)(value)
        )
      );
    const { items, preorders, wished } = yield* look(account);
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
      yield* note({ account: label, first: true });
      return { arrived: 0, purchases: 0, sales: 0 };
    }
    const { eventAttempts } = yield* settings.get;
    const outcome = yield* raiseEach(
      [
        ...booksToRaise(label, items, before, before.due ?? {}),
        ...salesToRaise(label, wished, before),
      ],
      before.due ?? {},
      eventAttempts
    );
    yield* store.set(
      key,
      Schema.encodeSync(SeenJson)(withDue(now, before, outcome.due))
    );
    yield* note({
      account: label,
      due: Object.keys(outcome.due).length,
      first: false,
      ...outcome.raised,
    });
    return outcome.raised;
  });

/**
 * What a check records: what it saw, and what is still due. A sale still due keeps the price it
 * is measured from, so the next check finds it cheaper again while it is.
 */
const withDue = (now: Seen, before: Seen, due: Due): Seen => ({
  ...now,
  due,
  wishlist: Object.fromEntries(
    Object.entries(now.wishlist).map(([asin, price]) => [
      asin,
      `sale/${asin}` in due ? (before.wishlist[asin] ?? null) : price,
    ])
  ),
});

const Checked = Schema.Struct({ checked_at: Schema.String });
const CheckedJson = Schema.fromJsonString(Checked);

/**
 * The schedule fires every five minutes; the check itself runs when `checkEveryMinutes` has
 * passed since the last one, so the interval is a setting that changes without a restart.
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
      // Only a tick the engine delivered runs the check: its invocation names the cron observer,
      // which no caller can. A direct call (an agent's included, with a tick of its own making)
      // does nothing, since a check raises audible::on-purchase, and that starts copies.
      const invocation = yield* CurrentInvocation;
      if (invocation?.observer === undefined) {
        log.set({ audible: { skipped: "not a tick the engine delivered" } });
        return;
      }
      const { checkEveryMinutes, watchAccounts } = yield* settings.get;
      if (checkEveryMinutes === 0) {
        log.set({ audible: { skipped: "off" } });
        return;
      }
      const store = yield* KeyValueStore.KeyValueStore;
      const last = yield* store.get("checked");
      const lastAt =
        last === undefined
          ? 0
          : Date.parse(Schema.decodeUnknownSync(CheckedJson)(last).checked_at);
      const nowAt = yield* Clock.currentTimeMillis;
      if (nowAt - lastAt < checkEveryMinutes * 60_000 - 30_000) {
        log.set({ audible: { skipped: "not due" } });
        return;
      }
      yield* store.set(
        "checked",
        Schema.encodeSync(CheckedJson)({
          checked_at: new Date(nowAt).toISOString(),
        })
      );
      const names = watchAccounts.length === 0 ? [""] : watchAccounts;
      // One account failing (signed out, Audible away) is its own wide event's business; the
      // others are still checked.
      yield* Effect.forEach(
        names,
        (name) =>
          checkAccount(name).pipe(
            Effect.catch((error) =>
              Effect.sync(() => {
                log.set({
                  audible: { [`failed_${name || "default"}`]: String(error) },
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
