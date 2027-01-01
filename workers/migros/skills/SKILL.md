---
name: migros
description: >-
  Finds products in Migros's online shop: price, size, what is on offer, ingredients, allergens and origin, without an account. Lists the delivery slots for a postcode. Reads a signed-in customer's cart, shopping lists, orders, addresses and Cumulus card, coupons, vouchers and receipts. Checkout and every change to the cart or an order are built but refuse for now. Use it when a person asks what Migros sells, what something costs there or what is in it, when it can deliver, where an order is, or what is in their Migros cart, on a list or on their Cumulus card.
---

# migros

This worker turns Migros's online shop (migros.ch) into functions, so an agent can do what a person does in the shop's own app: search, fill the cart, pick a slot, check out, follow the order. Migros offers no API to its customers, so the worker makes the same calls the shop's web app makes, through the `web-sessions` worker and a browser session it holds for the account; the worker never sees a password, cookie or payment detail. When `web-sessions` is not running, a function that reaches the shop fails with `NeedsAnotherRoute`, naming it.

**For now it only reads.** Every function that would change something in the shop (`migros::cart::add`, `set`, `remove`, `substitute`, `migros::list::to-cart`, `migros::order::reorder`, `migros::cumulus::activate`, `deactivate`, `migros::checkout::place`, `migros::order::edit`, `reslot`, `cancel`) fails with `NotOffered` and sends nothing, because nobody has yet seen the real shop answer its request. Do not retry it: tell the person what you would have done (the products and quantities) so they can do it in the shop's own app.

**At the real shop, `migros::product::search`, `migros::product::view`, `migros::offer::list` and `migros::slot::list` with a `zip` work for now, and need no account.** Search in German; names, ingredients and allergens come back in German. Prices and offers are the online shop's for a visitor, and can differ for an address or in a store. Never tell a person that a product is free of an allergen: `allergens` is the shop's own sentence, and what it leaves out, or a product without it, is not ruled out. `available` is no stock check. Once the person signed in, `migros::order::list`, `migros::address::list`, `migros::slot::list` and `migros::cumulus::vouchers` work as the account. The lists and the cart may fail with `UnexpectedAnswer` for now. One order, and Cumulus's card, coupons and list of receipts can be read too, though nobody has seen that work at the real shop yet. A receipt may come without its date, and a coupon with `minimumPurchaseUnknown`: say so, and do not guess. Favourites, checkout, `migros::order::preview-edit`, `migros::order::preview-reslot` and a single receipt's lines fail there with `NeedsAnotherRoute`: tell the person, and do not ask them to sign in again. A failure with `UnexpectedAnswer` is this worker's to fix: tell the person so. Only `NeedsPerson` means they have to do something. The cart is the account's newest shopping list: say its name, since the person can have another open in the shop.

**Orders and slots, said right.** Name an order to the person by its `number`; its `id` is only for the functions. A line's `product` may not be the id a search gives, so look the product up by name. Slot times are Swiss. A slot's `fee` is what the shop adds for that slot, so never call it the price of the delivery, nor a delivery free at `0`; a slot without `fee` is one whose fee the shop does not name. The shop's pages let a person pick any slot listed, but whether it also lists full ones has not been seen: say that the shop lists the slot, not that it is free. There is no pickup.

Every function on the account takes `account`, the name of a connected Migros account, and uses the default account without it; the four that spend (`migros::checkout::place`, `migros::order::edit`, `migros::order::reslot`, `migros::order::cancel`) need it named, and take `currency: "CHF"` as the preview gave it, so the person approves which account pays and how much. Products, lists, slots, orders and coupons are named by the ids the functions return. Money is always in centimes: CHF 2.95 is `295`.

Whatever changes what is charged is two steps: a preview offers a quote, and the spending function takes that quote as its whole input, all but what only the preview says (`expires`, `was` and an edit's `lines`), so the person approving the call sees exactly what will happen. `migros::checkout::prepare` then `migros::checkout::place`; `migros::order::preview-edit` then `migros::order::edit`; `migros::order::preview-reslot` then `migros::order::reslot`. Each runs only when iii's approval-gate records that a person allowed that very call, uses its quote once, and refuses with `Changed` if anything moved since the quote.

## When to Use

- A person wants "the usual": `migros::list::list`, then `migros::list::to-cart`, or `migros::order::list` and `migros::order::reorder` for a past order.
- When search, offers or favourites say `mayHaveMore`, tell the person there may be more. For search and offers, say how many products were `looked` at and report any `unreadable` hits or cards, even when the list is empty.
- A person names things to buy: `migros::product::search`, then `migros::cart::add` with the product's id.
- A person asks what is in the cart, or wants it changed: `migros::cart::view`, `migros::cart::set` (0 removes), `migros::cart::substitute` for what happens if something is missing on the day.
- A person asks when Migros can deliver: `migros::slot::list`, with their postcode as `zip`, or with their account for the fees.
- A person wants the cart delivered: `migros::slot::list`, then `migros::checkout::prepare` with a slot and the account, show the person the quote, then `migros::checkout::place` with it unchanged, without its `expires`, and the same account.
- `migros::checkout::place` fails with `Changed` or `QuoteGone`: prepare again and show the new quote; never reuse the old one.
- The shop lists no slot when the person wants one: observe `migros::slot::on-event` first, then call `migros::slot::watch`.
- A person asks where an order is, or wants it changed: `migros::order::list` for its `id`, then `migros::order::view`; `migros::order::cancel` with the account, the order's total from it and `currency: "CHF"`; `migros::order::preview-reslot` then `migros::order::reslot`, or `migros::order::preview-edit` then `migros::order::edit`, each with the quote unchanged, without its `expires`, `was` and, for an edit, `lines`.
- A person asks about Cumulus: `migros::cumulus::view`, `migros::cumulus::coupons` and `migros::cumulus::activate` before a shop, `migros::cumulus::receipts` for what was bought.
- If a write returns `WriteUnknown`, tell the person the change may have reached Migros. Do not send it again. Check the same account first with the function named by `check` (`migros::order::list`, `migros::cart::view` or `migros::cumulus::coupons`). An approval or quote already used stays used.
- A function fails with `NeedsPerson`: tell the person what `fix` says (a second factor, a captcha, a payment to confirm in their app); do not retry.
- A function fails with `NeedsAnotherRoute` or `RateLimited`: tell the person; do not retry sooner than `retryAfterSeconds`.

## Boundaries

- It never accepts or returns payment details. Checkout pays with the method saved in the shop; `migros::account::payment` always refuses and says where the person changes it.
- It never signs in. The person connects the account once on Connect's page; `migros::account::sign-in` always refuses.
- It spends only when a person allowed that very call in iii's approval-gate; anything else (a call still waiting, another worker, an allow rule, an "approve always" grant, a session in full mode) gets `NeedsPersonApproval`, whose `reason` says which. Never ask the person to grant it permanently.
- It does not redeem Cumulus vouchers: `migros::cumulus::redeem` always refuses, and the person picks one at checkout in the shop.
- It goes at a person's pace (one request per account at a time, at least `paceMillis` apart) and only calls what the shop's own pages call.
- Stores' stock and opening hours, recipes and other Migros sites are not this worker.
- A write refuses a call with a field it does not take ("it takes no field …") and changes nothing: correct the name and call again.

## Functions

- `migros::product::search`, `migros::product::view` — find products; one product with ingredients and allergens.
- `migros::offer::list` — the first `limit` offers online this week; with `query`, those among the first 100 products the search finds.
- `migros::favourite::list` — the account's favourites and products bought often.
- `migros::list::list`, `migros::list::view` — shopping lists, and one with its products.
- `migros::list::to-cart` — put a whole shopping list in the cart.
- `migros::cart::view` — the cart, its total, and what in it cannot be bought online.
- `migros::cart::add`, `migros::cart::set`, `migros::cart::remove` — add to, set or remove a product in the cart.
- `migros::cart::substitute` — what the shop does if a product is missing on the day.
- `migros::address::list` — the account's addresses, and which one deliveries go to.
- `migros::slot::list` — the delivery slots the shop lists for an address or a `zip`, with fees where it names them.
- `migros::checkout::prepare` — a quote for the cart in one slot; changes nothing.
- `migros::checkout::place` — place the quoted order and pay; spends money.
- `migros::order::list`, `migros::order::view` — orders with number, state and delivery time; one order's lines and whether it can still be cancelled. With `mayHaveMore` true the list is not all: say how many were `looked` at, never that there is none.
- `migros::order::reorder` — put a past order's products in the cart.
- `migros::order::cancel` — cancel an order that can still be changed, at its total; the person approves it.
- `migros::order::preview-reslot`, `migros::order::reslot` — quote, then make, a move to another slot; spends a different fee.
- `migros::order::preview-edit`, `migros::order::edit` — quote, then make, a change to an order's products; spends.
- `migros::cumulus::view` — the Cumulus card and its points.
- `migros::cumulus::coupons`, `migros::cumulus::activate`, `migros::cumulus::deactivate` — personal coupons; load one onto the card or take it off.
- `migros::cumulus::vouchers` — Cumulus vouchers and their value.
- `migros::cumulus::receipts`, `migros::cumulus::receipt` — purchases with the card; one receipt's lines.
- `migros::slot::watch` — start or refresh a watch for delivery slots.
- `migros::slot::watch-status` — read the snapshot, health and untold changes by `watch_id`.
- `migros::slot::unwatch` — stop by `watch_id`.
- `migros::slot::on-event` — observe new listings and the end of a watch.
- `migros::slot::watch-look` — internal check run by the worker.
- `migros::on-account-removed` — internal cleanup when Connect removes an account.
- `migros::watch::check` — check observed orders and carts if due.
- `migros::account::payment`, `migros::account::sign-in`, `migros::cumulus::redeem` — always refuse, saying where the person does it.
- `migros::on-order-changed`, `migros::on-cart-unavailable` — events to observe (below), not to call.

## Observing events

To follow delivery slots for this chat:

1. Choose a fresh `watch_id`. Observe `migros::slot::on-event` filtered on `input.watch_id` equal to that id.
2. Call `migros::slot::watch` with `watch_id`, `expires_at` (with offset, within 30 days) and `thing`. Give `thing` an optional account, an address id or a zip, and optional `from` and `days` (1 to 14). A zip alone uses no account. The default range starts today in Switzerland and lasts three days. Keep the returned `thing` for refreshes. If starting fails, remove the observer.
3. Report relevant listings from the initial snapshot now. Only new listings raise `slot_opened`. Compare ids and times, and read fees with `migros::slot::list`. The last day passing gives `range_ended`.
4. Act once per item’s `event_id`. Unless `final_event` is true, observe again before ending your turn and read `migros::slot::watch-status`. Check `untold` if the watch ended. An hour without an observer ends it. While away, you can miss short-lived listings.

The worker checks each of the following only while its event is observed, resuming from the previous look:

- `migros::on-order-changed` — an order moved to a new state (placed, in-preparation, on-the-way, delivered, cancelled, rejected); `from` is absent the first time an open order is seen.
- `migros::on-cart-unavailable` — products in the cart that cannot be bought online any more; only the newly unavailable ones.

**All three can come at the real shop once the person signed in, a slot watched by `zip` alone without that too, and none has been seen there yet,** so tell the person you will try, and never promise it. If the shop also lists full slots, one of them becoming free raises nothing. The order's event carries its `id`: read its number with `migros::order::view` before telling the person.

`migros::on-cart-unavailable` comes when the online shop does not offer a product at that look. Whether that is for a day or for good the shop does not say, and nobody has seen yet what it answers for one that is sold out: tell the person only that it cannot be bought online now, and never promise to say when something sells out. It waits while the answer is not clear, as when every product of the cart is gone at once. Observe it to suggest another product. Observe the others to tell the person when the delivery is on its way or that a slot was listed. Do not observe them to learn the result of your own call: every function returns what it changed. For orders and carts, filter on `input.account` for one account or `input.order` for one order; the event fields are in `get function info` for each event.

```ts
worker.registerFunction("myapp::on-migros-order", async ({ input }) => {
  if (input.to === "on-the-way") {
    const { account, order } = input;
    const { number } = await worker.call({
      function_id: "migros::order::view",
      payload: { account, order },
    });
    await tell(`Order ${number} is on its way`);
  }
  return null;
});
worker.observe(
  { function_id: "migros::on-order-changed" },
  "myapp::on-migros-order"
);
```
