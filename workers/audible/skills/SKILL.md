---
name: audible
description: >-
  A person's Audible account: their library with listening progress, pre-orders, the catalogue with prices and whether a credit buys a title, their wishlist, their membership and credit balance, buying a title with a credit or the card on file, returning one, and a playable copy of a book they own in storage. Use it when a person asks what they own or are listening to, looks for an audiobook, wants one wishlisted, bought or returned, or wants a book as a file.
---

# audible

This worker turns a person's Audible account into functions: what Audible's own app shows and does, through the API that app uses. Each function acts as one Audible account a person connected through `connect` with Amazon; the worker holds no token. Every function takes the account's name as `account`, using the default account when it is left out.

One account reaches every Audible marketplace (`us`, `uk`, `de`, `fr`, `ca`, `au`, `in`, `it`, `es`, `jp`, `br`), each its own store. Every function that asks Audible takes an optional `marketplace`, `us` unless given; library items, products and orders say the `marketplace` they are in, so pass it on to the next call about that title. Prices, credits and the catalogue are that marketplace's. A copy of a book is the book's own audio, decrypted for the person's account, in iii's `storage`: what a person may do with books they bought, for their own listening.

## When to Use

- A person asks what they own, what they are in the middle of, or what is finished: `audible::library::list` (`status` finished or unfinished), which without `marketplace` merges every marketplace the account has books in (`page` and `limit` apply in each), says with `next_page` that these may not be all (ask on with the same `limit` before saying what they own or don't) and with `cut_off` that some may be missing which no page has (then read from page 1 without `status`, `limit` 50, and go by each book's `finished`), and names under `left_out` one that refused, whose books are missing from the answer; then `audible::progress::get` for where they stopped, with the book's `marketplace` (`missing_positions` names the books without one; only `not_saved` can mean never opened).
- A person asks about books beside what they watch, one list for later or one history: `watching::…`, where Audible is the service `audible` and a book's id is its marketplace and ASIN, such as `de/B000000001`.
- A person asks about a pre-order: `audible::orders::list` with `preorders: true`; pre-orders are not in the library until released.
- A person looks for a book: `audible::catalog::search` by `keywords`, `title`, `author` or `narrator` (while `next_page` isn't null there may be more); `audible::book::get` for one title in full, its price, whether a credit buys it, and whether they own it.
- A person wants a title bought: read it with `audible::book::get` first, then `audible::book::buy` with its exact `title` and `pay` as it says (`credits` from `price.credits`, or `price` from `price.lowest`). It buys only after the person allowed this very call in approval-gate, once: `NeedsPersonApproval` means they did not (or the allow was used); tell the person what its message says, do not retry. `PriceChanged` means the title or price moved: read it again and ask again; `CannotBuy` says why it cannot be bought (owned, no credit, not sold).
- A person wants to remember a book: `audible::wishlist::add`; `audible::wishlist::list` shows prices and sales (ask on while `next_page` isn't null).
- A person asks how many credits they have: `audible::credits::get`; their plan and next bill: `audible::account::get`.
- A person wants a book returned: `audible::returns::preview` with its `asin` and the person's `reason`, then `audible::book::return` with exactly what the preview answered (`account`, `title`, `paid`, `reason`, `refund`). It returns only on the person's approval of exactly that call (`NeedsPersonApproval` otherwise). `NotAsAgreed` means the page changed: preview again and ask again.
- `NeedsPerson` from the credits or a return: the account's sign-in on Audible's website needs the person; show its `fix`, do not retry. `PageChanged`: Audible's page changed; say so (from a return, nothing was returned). `MaybeDone` from a return: it was confirmed but did not finish as expected, and the book is still in the library or the library could not be read; it may have gone through, so check `audible::library::get` later and never ask again as if nothing happened. `amount_confirmed: false`: tell the person what the confirmation says instead.
- A person or a worker wants a book as a file: `audible::book::download`, with the book's `marketplace` from the library. An agent's call may wait for the person's yes, each call again too. It answers `working` for minutes on a long book: call again with the same input until `done`, then use its `file` in storage.
- A function fails with `NotOffered` (bookmarks, setting a position, collections, statistics, Plus titles, marking finished, rating): tell the person what its `route` says; do not retry.
- `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url`; only they can sign in.

## Boundaries

- It reads and buys; it never plays audio. A copy is a file in storage for a player or another worker.
- Buying spends a credit or money at once: Audible has no quote step, so the approved `title` and `pay` are the confirmation.
- For returns and credits, pass the app account name even after a rename. Only its linked website can be used. If the link is missing, the person chooses the app account and marketplace in Connections and finishes website sign-in. Wait for **Connected**. Never match names or remove the app login.
- `NeedsPerson` with `why: "never_signed_in"` means the linked website still needs sign-in for the requested marketplace (`us` by default).
- Bookmarks, notes and clips live on another Amazon address; `audible::bookmarks::list` refuses until connect can sign requests there.
- Some titles are offered only with Widevine; their download fails with `not_licensed`.
- Events come from a check every `checkEveryMinutes` (60): they arrive within that time, not at once. A raise that failed is raised again at the next check, up to `eventAttempts` (5) tries that may have landed, then given up (`gave_up` on the check's wide event); one the engine refused stays due until it goes out. Each event names its `marketplace`, and can arrive twice: a purchase or an arrival dedupes on `account`, `marketplace` and `asin`.

## Functions

- `audible::library::list` — the books owned, newest first, with progress, in every marketplace reached
- `audible::library::get` — one owned book: progress, whether it can still be returned
- `audible::progress::get` — where listening stopped in up to 25 books
- `audible::progress::set` — set where listening stopped (refuses: needs the book's acr)
- `audible::bookmarks::list` — bookmarks, notes and clips in one book (refuses: needs connect)
- `audible::orders::list` — orders of about six months, pre-orders among them
- `audible::collections::list` — the person's collections (refuses: not built)
- `audible::collections::add` — put a book in a collection (refuses: not built)
- `audible::collections::create` — create a collection (refuses: not built)
- `audible::collections::remove` — take a book out of a collection (refuses: not built)
- `audible::stats::get` — listening time by day or month (refuses: not built)
- `audible::plus::add` — add a Plus title to the library (refuses: not built)
- `audible::plus::remove` — remove a Plus title from the library (refuses: not built)
- `audible::library::mark-finished` — mark a book finished or not (refuses: not built)
- `audible::book::rate` — rate and review a book (refuses: not built)
- `audible::catalog::search` — search the store, with prices and credit eligibility
- `audible::book::get` — one title in full, its price for this account, whether owned
- `audible::wishlist::list` — the wishlist with current prices
- `audible::wishlist::add` — put a title on the wishlist
- `audible::wishlist::remove` — take a title off the wishlist
- `audible::account::get` — membership plan, status and next bill
- `audible::credits::get` — credits available now, from Audible's website
- `audible::book::buy` — buy a title with a credit or the card, exactly as approved
- `audible::returns::preview` — what returning a book gives back, as Audible's page shows it; changes nothing
- `audible::book::return` — return a book exactly as previewed and approved
- `audible::book::download` — a playable copy of an owned book in storage
- `audible::on-purchase` — event: a book appeared in the library
- `audible::on-preorder-arrived` — event: a pre-order was released
- `audible::on-wishlist-sale` — event: a wishlist title got cheaper

## Observing events

`audible::on-purchase` is raised when a book appears in the library (bought, from Plus, free, or a pre-order released), `audible::on-preorder-arrived` when a pre-order is released, and `audible::on-wishlist-sale` when a wishlist title gets cheaper than at the last check and below its list price. Observe them to act on a change without polling: copying each new book, telling the person about a sale. Each carries `account`, `marketplace`, `asin`, `title` and `authors`; a sale adds `price`, `was` and `list`.

```ts
worker.registerFunction("myapp::on-new-book", async ({ input }) => {
  await worker.call({
    function_id: "audible::book::download",
    payload: { asin: input.asin, marketplace: input.marketplace },
  });
  return null;
});
worker.observe(
  {
    function_id: "audible::on-purchase",
    filters: { "input.kind": { $eq: "owned" } },
  },
  "myapp::on-new-book"
);
```
