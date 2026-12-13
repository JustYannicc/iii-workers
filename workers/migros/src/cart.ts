// The cart, favourites and shopping lists. In Migros's web app the cart is a shopping list (the
// one it has active), so one route reads and changes both: PUT v3/items sets each named item's
// quantity, and the shop answers with the whole list.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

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
import { ask, noteOn } from "./migros/client.ts";
import { routes } from "./migros/routes.ts";
import {
  centimes,
  fromSubstitution,
  itemsOf,
  ListDetails,
  ListOverview,
  toCartLine,
  toProduct,
  WireProduct,
} from "./migros/wire.ts";
import type { WireItem } from "./migros/wire.ts";
import { settings } from "./settings.ts";

const note = noteOn("cart");

const toCart = (list: ListDetails): Cart => {
  const lines = itemsOf(list).map(toCartLine);
  return {
    lines,
    total: centimes(list.totals.price),
    unavailable: lines
      .filter((line) => !line.product.available)
      .map((line) => line.product.id),
  };
};

/** The id of the list the shop has active: the cart. */
export const cartId = (account: string | undefined) =>
  Effect.gen(function* findCart() {
    const lists = yield* ask(routes.lists(account), ListOverview);
    // Never a guess: changing a shopping list the person keeps, as if it were the cart, is worse
    // than refusing.
    const [active, ...others] = lists.filter((list) => list.isActive === true);
    if (active === undefined || others.length > 0) {
      return yield* new UnexpectedAnswer({
        reason: "not exactly one shopping list is marked as the cart",
        route: "GET /shopping-list/public/v1/lists/overview",
      });
    }
    return active.shoppingListId;
  });

/** The cart as the shop has it: its id and its items. */
export const readCart = (account: string | undefined) =>
  Effect.gen(function* readTheCart() {
    const id = yield* cartId(account);
    const request = routes.list(account, id);
    const list = yield* ask(request, ListDetails, { id, what: "cart" });
    return { id, items: itemsOf(list), list };
  });

export const cartOf = (account: string | undefined) =>
  readCart(account).pipe(Effect.map(({ list }) => toCart(list)));

interface Change {
  readonly product: string;
  readonly quantity: number;
  readonly note?: string | undefined;
  readonly substitution?: Substitution | undefined;
}

/** Set each changed item in the cart; the shop answers with the whole cart. */
const change = (
  account: string | undefined,
  id: string,
  changes: readonly Change[]
) =>
  ask(
    routes.setItems(
      account,
      id,
      changes.map((item) => ({
        id: item.product,
        quantity: item.quantity,
        type: "PRODUCT",
        ...(item.note === undefined ? {} : { note: item.note }),
        ...(item.substitution === undefined
          ? {}
          : { replacement: fromSubstitution(item.substitution) }),
      }))
    ),
    ListDetails
  ).pipe(Effect.map(toCart));

const quantityIn = (items: readonly WireItem[], product: string) =>
  items.find((item) => item.id === product)?.quantity ?? 0;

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
      const request = routes.favourites(account, limit ?? searchLimit);
      const answer = yield* ask(
        request,
        Schema.Struct({ products: Schema.Array(WireProduct) })
      );
      yield* note({ favourites: answer.products.length });
      return { products: answer.products.map(toProduct) };
    })
);

export const listListsLive = implement(listLists, ({ account }) =>
  ask(routes.lists(account), ListOverview).pipe(
    Effect.map((lists) => ({
      lists: lists.map((list) => ({
        id: list.shoppingListId,
        items: list.itemsCount,
        name: list.shoppingListName,
        shared: (list.collaborators?.length ?? 0) > 0,
      })),
    }))
  )
);

const readList = (account: string | undefined, id: string) =>
  ask(routes.list(account, id), ListDetails, { id, what: "shopping list" });

export const viewListLive = implement(viewList, ({ account, list }) =>
  readList(account, list).pipe(
    Effect.map((details) => ({
      id: details.shoppingListId,
      items: itemsOf(details).map((item) => ({
        ...(item.note === undefined ? {} : { note: item.note }),
        product: toProduct(item.product),
        quantity: item.quantity,
      })),
      name: details.name,
    }))
  )
);

export const listToCartOnceConfirmed = ({
  account,
  list,
}: typeof listToCart.input.Type) =>
  Effect.gen(function* listIntoCart() {
    const details = yield* readList(account, list);
    return yield* addAll(
      account,
      itemsOf(details).map((item) => ({
        product: item.id,
        quantity: item.quantity,
      }))
    );
  });
