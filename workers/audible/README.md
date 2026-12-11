# audible

A person's Audible account as functions: their library with listening progress, pre-orders, the catalogue with prices and credit eligibility, their wishlist, their membership, buying a title with a credit or the card on file, and a playable copy of a book they own put into iii's [`storage`](https://github.com/iii-hq/workers/tree/main/storage). Changes arrive as events: a new book, a released pre-order, a wishlist title on sale.

Audible has no public API. This worker speaks the one Audible's own apps use, which community clients ([mkb79/Audible](https://github.com/mkb79/Audible), [Libation](https://github.com/rmcrackan/Libation), [audible-rs](https://github.com/mkb79/audible-rs)) have followed for years. Each function acts as an account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect); the worker never holds a token.

**What it is for:** a person's own use of their own Audible account, as they would use Audible's app. Copies are of books that account bought, for that person's own listening, kept in their own storage; nothing is published, shared or redistributed.

## Install

```sh
iii call compose::add worker=audible
iii call compose::add worker=connect
```

It needs iii's `storage` worker for copies, and `state` and `cron` for the events.

## Quickstart

```sh
iii call audible::library::list status=unfinished
# { "items": [ { "asin": "B0EXAMPLE1", "title": "…", "percent_complete": 42.5, "seconds_left": 31200, … } ] }

iii call audible::book::get asin=B0EXAMPLE3
# { "title": "…", "narrators": ["…"], "runtime_minutes": 612, "price": { "credits": 1, "lowest": { "amount": 9.95, "currency": "EUR" }, … }, "owned": false }

iii call audible::book::download asin=B0EXAMPLE1
# { "status": "working", "stage": "download", … }   later, the same call:
# { "status": "done", "file": { "bucket": "media", "key": "audible/B0EXAMPLE1/book.m4b" }, "chapters": [ … ], … }
```

## Configuration

Every setting changes while the worker runs, with `configuration::set` on the entry `audible`.

| Setting | Default | For |
| --- | --- | --- |
| `pageSize` | 20 | Items on one page of a list when the caller does not say |
| `bucket`, `prefix` | `media`, `audible/` | Where copies go: `<bucket>/<prefix><asin>/` |
| `maxDownloadMb` | 4096 | The largest book copied |
| `waitSeconds` | 20 | How long `audible::book::download` waits before answering `working` |
| `checkEveryMinutes` | 60 | How often the library, orders and wishlist are checked for events; 0 never |
| `watchAccounts` | `[]` | The accounts checked, by name; empty checks the default account |
| `eventAttempts` | 5 | Tries an event whose raise may have landed gets before the check gives it up (`gave_up`); a refused raise is tried without bound |

### Accounts

Each Audible store is its own address and its own account in connect: `api.audible.com` (us), `api.audible.co.uk` (uk), `api.audible.de` (de), and `.fr`, `.ca`, `.com.au`, `.in`, `.it`, `.es`, `.co.jp`, `.com.br`. One Amazon sign-in serves every store, so a person with books in two stores connects two accounts named for them.

**Connect cannot sign in to Audible yet.** Audible's apps register as a device of the person's Amazon account (a code entered at `amazon.<tld>/code`), keep a refresh token and a device key, and send an hourly access token in `x-amz-access-token`. Until connect has that kind of sign-in, the description in `src/service.ts` says `api_key` with that header, so the worker registers and its requests have the right shape. What connect needs is under [Needs from Connect](#needs-from-connect).

## Functions

| Function | Input | Returns |
| --- | --- | --- |
| `audible::library::list` | `{ account?, limit?, page?, status?: all \| finished \| unfinished }`; with a status it reads on through the library until the page is full | `items`: books with `finished`, `percent_complete`, `seconds_left`, `kind` (owned, plus, free), `purchased_at`, `returnable` |
| `audible::library::get` | `{ account?, asin }` | One of those |
| `audible::progress::get` | `{ account?, asins }` (up to 25) | `positions`: `{ asin, position_ms, updated_at }`; a book never opened is left out |
| `audible::orders::list` | `{ account?, preorders? }` | `orders` of about six months: `asins`, `ordered_at`, `preorder`, `state` |
| `audible::catalog::search` | `{ account?, keywords?, title?, author?, narrator?, sort?, limit?, page? }` | `products` with `price` and `in_plus_catalog`, `total` |
| `audible::book::get` | `{ account?, asin }` | The title in full: authors, narrators, length, series, summary, rating, `price` (`credits`, `list`, `lowest`, `on_sale`), `in_plus_catalog`, `owned` |
| `audible::wishlist::list` | `{ account?, limit?, page? }` | `items` with prices, `total` |
| `audible::wishlist::add`, `audible::wishlist::remove` | `{ account?, asin }` | `{ asin, wishlisted }`; repeating either changes nothing |
| `audible::account::get` | `{ account? }` | `marketplace`, `membership` (plan, status, next bill and credit), `credits: null` |
| `audible::book::buy` | `{ account?, asin, title, pay: { with: "credit", credits } \| { with: "card", price } }` | `{ asin, title, paid, order_id? }` |
| `audible::book::download` | `{ account?, asin, wait_seconds?, fresh? }` | `status: done` with `file`, `cover`, `chapters`, `runtime_ms`; or `status: working` with `stage` |
| `audible::progress::set`, `audible::collections::list`, `audible::collections::add`, `audible::collections::create`, `audible::collections::remove`, `audible::stats::get`, `audible::plus::add`, `audible::plus::remove`, `audible::library::mark-finished`, `audible::book::rate` |  | Refuse with `NotOffered`: in the API, not built yet |
| `audible::bookmarks::list`, `audible::book::return` |  | Refuse with `NotOffered`, naming the other route that will serve them |

**Buying.** Audible places an order the moment it is asked; there is no quote to confirm. So `audible::book::buy` takes the exact title and the cost (`price.credits` or `price.lowest` from `audible::book::get`), reads the title from Audible again, and spends nothing when the title, the credit or the price differs (`PriceChanged`), the title is owned, a credit cannot buy it or Audible does not sell it here (`CannotBuy`). Then it buys only on the person's own decision about exactly this purchase: recorded for these arguments, shown to them in words (the title, its author, the cost), used once (`src/approval.ts`). The rules answering `continue`, through a standing allow or a permissive mode, is not that decision, and a call the rules would only hold is refused before anything is sent (it is served under `guard()`). One shared helper is to record such decisions for every worker on iii's `approval-gate`; until it is on the engine, nothing is approved and **`audible::book::buy` buys nothing**, failing with `NotApproved` and the words it would have shown. The same holds for every function here that changes the account in a way a person must decide: returning, setting a position, marking finished, rating and Plus titles are served under the guard too.

**Copies.** `audible::book::download` asks Audible for a download licence as the account, streams the file it names to disk, opens its voucher with the account's device registration (from connect), decrypts the audio in place without encoding it again, and puts it into storage as an M4B with its chapters, beside `cover.jpg` and `copy.json`. A copy already there comes back at once. A long book takes minutes: the call answers `working` after `wait_seconds`, and the same call again joins the copy under way. Copies under way live in the worker's memory; a restart cuts them and the next call starts over. A copy that failed is answered from memory for ten minutes, so a caller that only asks with a short wait still learns why; `fresh: true` tries again at once. A description whose audio has since been deleted from storage does not count: the copy is made again. A file Audible serves without DRM is stored as it comes.

**Its own download, as a stopgap.** A book is hundreds of megabytes, and iii's `web::fetch` hands a body back in its answer, at most 5 MiB, truncating larger ones. So the book is fetched here, with the same address guard (`address-guard`: HTTPS only, no private or local address, every redirect checked) and a size limit, and streamed to disk; the cover, a few kilobytes, goes through `web::fetch`. A `web` that streams a large file into `storage` is a change offered to iii ([docs/upstream.md](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md#web-fetch-a-large-file-to-storage-streamed)); when it is there, the book goes through it and this path goes.

**The device facts are credential material.** A download's voucher is sealed for the account's device registration: customer id, device serial number and device type. With them, the worker opens a book's voucher into that book's key. So they are treated like a credential: the worker asks connect for them only to open a voucher, keeps them and the key in memory for that copy alone, never returns them from a function, never puts them on a wide event or a log line, and keeps every payload out of traces. `connect::accounts::device` answering them must be closed to agents (Needs from Connect).

**Events.** `audible::on-purchase`, `audible::on-preorder-arrived` and `audible::on-wishlist-sale` come from a check every `checkEveryMinutes`, which keeps what it saw in `state` (scope `audible.watch`). The first check of an account records what is there and raises nothing. Each event is raised through the engine on its own: one that fails holds nothing after it. What a check saw is recorded whatever its raises answer, and a raise that failed stays due (`due` in that record, by `purchase/<asin>`, `arrived/<asin>` or `sale/<asin>`, with its tries) and is raised again at the next check while it still applies: the book is still in the library, or the title is still on the wishlist, on sale and cheaper than the price it dropped from, which a sale still due keeps. A failed raise is said on the check's wide event as `not_raised`, with the engine's code. A raise that may have landed (`TIMEOUT`, a lost answer) counts a try; after `eventAttempts` tries the check gives the event up for good and says `gave_up` with its id. A raise the engine refused (`FORBIDDEN`, `function_not_found`) never landed, counts nothing, and stays due until the engine takes it. So an event arrives at least once, except one given up on, which is always said: a purchase or an arrival dedupes on `account` and `asin`.

## What Audible's app does, and where it is here

| In Audible's app | Through the API: 12 built, 10 refusing until built | Needs another route: 2 functions, 1 field | Not possible: 1 |
| --- | --- | --- | --- |
| Library, progress, finished | `audible::library::list`, `library::get`, `progress::get` |  |  |
| Pre-orders | `audible::orders::list` |  |  |
| Search the store, read a title, its price and credit | `audible::catalog::search`, `book::get` |  |  |
| Wishlist read, add, remove | `audible::wishlist::list`, `add`, `remove` |  |  |
| Membership and next bill | `audible::account::get` |  |  |
| Buy with a credit or the card | `audible::book::buy` (buys only on a person's approval of exactly that purchase) |  |  |
| Download a book to listen offline | `audible::book::download` (a copy in storage) |  |  |
| Set where listening stopped | `audible::progress::set`, not built: `PUT /1.0/lastpositions/{asin}` with the book's `acr` |  |  |
| Collections: read, create, add to, take out of | `audible::collections::list`, `collections::create`, `collections::add`, `collections::remove`, not built: `/1.0/collections` |  |  |
| Listening statistics | `audible::stats::get`, not built: `/1.0/stats/aggregates` |  |  |
| Plus titles, add and remove | `audible::plus::add`, `plus::remove`, not built: `PUT`/`DELETE /1.0/library/item` |  |  |
| Mark a book finished | `audible::library::mark-finished`, not built: the apps' request is not documented yet |  |  |
| Rate and review a book | `audible::book::rate`, not built: the apps' request is not documented yet |  |  |
| Credit balance |  | `audible::account::get` `credits`: Audible's website account page, through a signed-in web session (the app API has no balance) |  |
| Return a book |  | `audible::book::return`: Audible's Return page through a signed-in web session (Audible returns only on its website) |  |
| Bookmarks, notes, clips |  | `audible::bookmarks::list`: connect signing requests to `cde-ta-g7g.amazon.com` |  |
| Download a title offered only with Widevine |  |  | `audible::book::download` fails with `not_licensed`: Widevine licences go only to an Android device registration |

Every function marked not built, and every function in the middle column, refuses with `NotOffered`, naming its route.

**Events, 3:** `audible::on-purchase`, `audible::on-preorder-arrived`, `audible::on-wishlist-sale`.

Playing audio is a player's job: a copy in storage plays anywhere, and [`audiobook-feed`](https://github.com/JustYannicc/iii-workers/tree/main/workers/audiobook-feed) serves it to podcast apps.

## Needs from Connect

1. **An Amazon device sign-in.** Register as a device of the person's Amazon account: the device code (`POST api.amazon.<tld>/auth/create/codepair`, the person enters the code at `amazon.<tld>/code`, then `POST /auth/register` with the code pair), or Amazon's sign-in page for accounts without one. Keep the refresh token, the ADP token and device key, the device serial, type and the customer id; renew the hourly access token at `api.amazon.<tld>/auth/token` (`source_token_type: refresh_token`, `requested_token_type: access_token`, `app_name: Audible`); send it as `x-amz-access-token` (not `Authorization: Bearer`: Audible refuses that now). Remove the device at Amazon when the account is removed, never with `deregister_all_existing_accounts: true`, which signs out the person's phone too. Identity: the registration's `customer_info` (`user_id`, `name`).
2. **The store as a fixed list of sites**: `api.audible.com`, `.co.uk`, `.de`, … as above, rather than any host.
3. **`connect::accounts::device`**: `{ service, account? }` → `{ customer_id, device_serial_number, device_type }`, the registration's facts a download's voucher is encrypted for, never its tokens or key (`src/device.ts` has the contract). With a voucher they give a book's key, so they are credential material: the function is denied to agents, answers only the audible worker if connect can tell its caller, and keeps its payloads out of traces. Until it exists a download fails with `no_device`.
4. **ADP request signing for a second address**, `cde-ta-g7g.amazon.com`, where bookmarks live: it refuses the access token and wants each request signed with the device key (`x-adp-token`, `x-adp-alg`, `x-adp-signature` over method, path, date and body).
5. **Importing an existing registration** (an audible-cli auth file's fields, by reference), so a person who already registered a device does not sign in again. Registrations made before October 2026 with the old device profile still read but are refused download licences ([mkb79/Audible#909](https://github.com/mkb79/Audible/issues/909)): those need one new sign-in for copies.
6. Header names with an underscore in `api.headers`: the apps send `device_idiom: phone` with a licence request. Whether licences need it is not known.

## Failures

Every function can fail with connect's `AccountNotFound`, `SignInRequired` (both carry `sign_in_url`), `ServiceUnavailable`, `AnswerTooLarge`, or `ServiceRefused` (Audible's status and reason) and `UnexpectedAnswer`. `audible::book::buy` adds `PriceChanged`, `CannotBuy` and `NotApproved`, in all of which nothing was bought. `audible::book::download` adds `DownloadFailed` with a `reason`: `not_owned`, `not_licensed` (Audible refused, with its reason, or offers only Widevine), `no_device`, `unreadable`, `unavailable` (storage), `too_large` or `failed`.

## Permissions

Reads and copies are open to agents; buying, returning, setting a position, marking finished, rating, Plus titles, collections and changing the wishlist need approval, and buying needs the person's own approval of exactly that purchase on top ([iii-permissions.yaml](https://github.com/JustYannicc/iii-workers/blob/main/workers/audible/iii-permissions.yaml)). The worker keeps every function's input and output out of the engine's traces: they are a person's library and purchases.

## Observability

Each invocation is one wide event with the account, Audible's status, and what the call was about (`audible.asin`, counts, the stage of a copy), never a token, a voucher or a key.

## Files

| File | For |
| --- | --- |
| `src/contracts.ts`, `src/contracts/` | Every function's contract (`audible/contracts`) |
| `src/service.ts` | Where the API lives, the stores, how connect sends a request |
| `src/answers.ts` | Audible's answers and how they become this worker's shapes |
| `src/library.ts`, `src/store.ts`, `src/purchase.ts` | The library, positions and orders; the catalogue, wishlist and membership; buying |
| `src/approval.ts` | A person's decision about exactly one call, and that nothing is approved until the shared helper is on the engine |
| `src/download.ts`, `src/copies.ts`, `src/files.ts` | A copy: licence, download, decryption, storage; the copy outliving its call |
| `src/aaxc.ts`, `src/voucher.ts` | AAXC decryption in place, and opening a licence's voucher |
| `src/device.ts` | The device facts asked of connect |
| `src/watch.ts`, `src/look.ts`, `src/raises.ts` | The check behind the events: what it reads, what changed, raising each and what stays due |
| `live/stand-in.ts` | A stand-in Audible on loopback and `connect::accounts::device`, for a proof on a throwaway engine: run the worker with `AUDIBLE_API_URL` pointing at it and `AUDIBLE_ALLOW_PRIVATE_CONTENT=1`, and link an account with the token it expects. Both variables are the host's, never a caller's |
| `tests/` | Every function against connect's stand-in; a copy end to end with a stand-in download server and storage, on a chaptered M4B encrypted as Audible serves it |
