// The cart, favourites and shopping lists. In Migros's web app the cart is a shopping list, so one
// route reads and changes both: PUT v3/items sets each named item's quantity, and the shop answers
// with the whole list. A list holds ids alone; the products come from their cards.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import { productsWith } from "./catalogue.ts";
import {
  listFavourites,
  listLists,
  ShopRefused,
  UnexpectedAnswer,
  viewCart,
  viewList,
} from "./contracts.ts";
import type {
  Cart,
  Substitution,
  addToCart,
  listToCart,
  removeFromCart,
  setInCart,
  substituteInCart,
} from "./contracts.ts";
import {
  afterwards,
  ask,
  decodeWrite,
  noteOn,
  write,
} from "./migros/client.ts";
import { routes } from "./migros/routes.ts";
import {
  centimes,
  fromSubstitution,
  given,
  itemsOf,
  ListDetails,
  ListOverview,
  toCartLine,
  toProduct,
  WireProduct,
} from "./migros/wire.ts";
import type { ListId, WireItem } from "./migros/wire.ts";
import { settings } from "./settings.ts";

const note = noteOn("cart");

const PRODUCT = "PRODUCT";
const UID = /^\d+$/u;

/** A list's entries that name a product, each with it; which cannot be bought online; the rest. */
const readItems = (list: ListDetails) =>
  Effect.gen(function* products() {
    const items = itemsOf(list);
    const named = items.filter(
      ({ id, type }) => type === PRODUCT && UID.test(String(id))
    );
    const { answered, read, unread } = yield* productsWith(
      named.map(({ id }) => Number(id))
    );
    yield* note({ entries: items.length, unread });
    const byId = new Map(
      read.map((card) => [String(card.uid), toProduct(card)])
    );
    return {
      others: items.length - named.length,
      sold: named.flatMap((item) => {
        const product = byId.get(String(item.id));
        return product === undefined ? [] : [{ item, product }];
      }),
      /** Whether those without a card are gone: each that came was readable, and some came each time. */
      sure: unread === 0 && answered,
      unavailable: named
        .map(({ id }) => String(id))
        .filter((id) => byId.get(id)?.available !== true),
    };
  });

const lookThrough = (list: ListDetails) =>
  Effect.gen(function* cart() {
    const { others, sold, sure, unavailable } = yield* readItems(list);
    const lines = sold.map(({ item, product }) => toCartLine(item, product));
    const estimated = list.totals?.onlineTotal?.estimatedTotal;
    const answer: Cart = {
      lines,
      name: list.name,
      others,
      total:
        estimated === undefined || estimated === null
          ? lines.reduce(
              (sum, { product, total }) =>
                sum + (product.available ? total : 0),
              0
            )
          : centimes({ value: estimated }),
      unavailable,
    };
    return { cart: answer, sure };
  });

const toCart = (list: ListDetails) =>
  lookThrough(list).pipe(Effect.map(({ cart }) => cart));

/**
 * The id of the list the shop's pages open as the cart: the newest. The shop marks none; its pages
 * remember on the device when the person picked another, which no other device sees, this one
 * included. So the cart is named wherever it is read.
 */
export const cartId = (account: string | undefined) =>
  Effect.gen(function* findCart() {
    const request = routes.lists(account);
    const lists = yield* ask(request, ListOverview);
    const [newest, other] = lists.toSorted((a, b) =>
      (b.createdAt ?? "").localeCompare(a.createdAt ?? "")
    );
    const unsure = (reason: string) =>
      new UnexpectedAnswer({
        reason,
        route: `${request.method} ${request.path}`,
      });
    if (newest === undefined) {
      return yield* unsure(
        "the account has no shopping list, which is what a cart is"
      );
    }
    if (other !== undefined && (newest.createdAt ?? "") === "") {
      return yield* unsure(
        "none of the account's lists says when it was made, so the cart cannot be told from the others"
      );
    }
    return newest.shoppingListId;
  });

/** The cart as the shop has it: its id and its items. */
export const readCart = (account: string | undefined) =>
  Effect.gen(function* readTheCart() {
    const id = yield* cartId(account);
    const request = routes.list(account, id);
    const list = yield* ask(request, ListDetails, {
      id: String(id),
      what: "cart",
    });
    return { id, items: itemsOf(list), list };
  });

export const cartOf = (account: string | undefined) =>
  readCart(account).pipe(Effect.flatMap(({ list }) => toCart(list)));

/**
 * The cart for the watch, with whether the products without a card are really gone. An odd or empty
 * answer to the cards says nothing of what the shop sells.
 */
export const cartLookedAt = (account: string | undefined) =>
  readCart(account).pipe(Effect.flatMap(({ list }) => lookThrough(list)));

interface Change {
  readonly product: string;
  readonly quantity: number;
  readonly note?: string | undefined;
  readonly substitution?: Substitution | undefined;
}

/** Set each changed item in the cart; the shop answers with the whole cart. */
const change = (
  account: string | undefined,
  id: ListId,
  changes: readonly Change[]
) =>
  write(
    routes.setItems(
      account,
      id,
      changes.map((item) => ({
        id: UID.test(item.product) ? Number(item.product) : item.product,
        quantity: item.quantity,
        type: PRODUCT,
        ...(item.note === undefined ? {} : { note: item.note }),
        ...(item.substitution === undefined
          ? {}
          : { replacement: fromSubstitution(item.substitution) }),
      }))
    ),
    "migros::cart::view"
  ).pipe(
    Effect.flatMap(decodeWrite(ListDetails, "migros::cart::view")),
    Effect.flatMap((details) =>
      toCart(details).pipe(afterwards("migros::cart::view"))
    )
  );

const quantityIn = (items: readonly WireItem[], product: string) =>
  items.find((item) => String(item.id) === product)?.quantity ?? 0;

/** Add these quantities to what the cart holds, at most 99 of one product. */
export const addAll = (
  account: string | undefined,
  wanted: readonly { readonly product: string; readonly quantity: number }[]
) =>
  Effect.gen(function* addingAll() {
    const cart = yield* readCart(account);
    const totals = new Map<string, number>();
    for (const { product, quantity } of wanted) {
      totals.set(
        product,
        (totals.get(product) ?? quantityIn(cart.items, product)) + quantity
      );
    }
    yield* note({ added: wanted.length });
    return yield* change(
      account,
      cart.id,
      [...totals].map(([product, quantity]) => ({
        product,
        quantity: Math.min(quantity, 99),
      }))
    );
  });

export const viewCartLive = implement(viewCart, ({ account }) =>
  cartOf(account)
);

export const addToCartOnceConfirmed = (input: typeof addToCart.input.Type) =>
  Effect.gen(function* adding() {
    const cart = yield* readCart(input.account);
    const quantity = Math.min(
      quantityIn(cart.items, input.product) + (input.quantity ?? 1),
      99
    );
    yield* note({ product: input.product, quantity });
    return yield* change(input.account, cart.id, [
      { note: input.note, product: input.product, quantity },
    ]);
  });

export const setInCartOnceConfirmed = ({
  account,
  product,
  quantity,
}: typeof setInCart.input.Type) =>
  Effect.gen(function* setting() {
    const id = yield* cartId(account);
    yield* note({ product, quantity });
    return yield* change(account, id, [{ product, quantity }]);
  });

export const removeFromCartOnceConfirmed = ({
  account,
  product,
}: typeof removeFromCart.input.Type) =>
  Effect.gen(function* removing() {
    const id = yield* cartId(account);
    yield* note({ product, quantity: 0 });
    return yield* change(account, id, [{ product, quantity: 0 }]);
  });

export const substituteInCartOnceConfirmed = (
  input: typeof substituteInCart.input.Type
) =>
  Effect.gen(function* substituting() {
    const cart = yield* readCart(input.account);
    const quantity = quantityIn(cart.items, input.product);
    if (quantity === 0) {
      return yield* new ShopRefused({
        reason: `product ${input.product} is not in the cart`,
        status: 404,
      });
    }
    yield* note({
      product: input.product,
      substitution:
        typeof input.substitution === "string" ? input.substitution : "product",
    });
    return yield* change(input.account, cart.id, [
      { product: input.product, quantity, substitution: input.substitution },
    ]);
  });

export const listFavouritesLive = implement(
  listFavourites,
  ({ account, limit }) =>
    Effect.gen(function* favourites() {
      const { searchLimit } = yield* settings.get;
      const most = limit ?? searchLimit;
      const request = routes.favourites(account, most);
      const answer = yield* ask(
        request,
        Schema.Struct({ products: Schema.Array(WireProduct) })
      );
      yield* note({ favourites: answer.products.length });
      return {
        mayHaveMore: answer.products.length >= most,
        products: answer.products.map(toProduct),
      };
    })
);

export const listListsLive = implement(listLists, ({ account }) =>
  ask(routes.lists(account), ListOverview).pipe(
    Effect.map((lists) => ({
      lists: lists.map((list) => ({
        id: String(list.shoppingListId),
        items: list.itemsCount,
        name: list.shoppingListName,
        // The owner is one of them.
        shared: (list.collaborators?.length ?? 0) > 1,
      })),
    }))
  )
);

const readList = (account: string | undefined, id: string) =>
  ask(routes.list(account, id), ListDetails, { id, what: "shopping list" });

export const viewListLive = implement(viewList, ({ account, list }) =>
  Effect.gen(function* view() {
    const details = yield* readList(account, list);
    const { others, sold, unavailable } = yield* readItems(details);
    return {
      id: String(details.shoppingListId),
      items: sold.map(({ item, product }) => ({
        ...given("note", item.note),
        product,
        quantity: item.quantity ?? 1,
      })),
      name: details.name,
      others,
      unavailable,
    };
  })
);

export const listToCartOnceConfirmed = ({
  account,
  list,
}: typeof listToCart.input.Type) =>
  Effect.gen(function* listIntoCart() {
    // Added to itself, the cart would double.
    if (list === String(yield* cartId(account))) {
      return yield* cartOf(account);
    }
    const details = yield* readList(account, list);
    return yield* addAll(
      account,
      itemsOf(details)
        .filter(({ type }) => type === PRODUCT)
        .map((item) => ({
          product: String(item.id),
          quantity: item.quantity ?? 1,
        }))
    );
  });
