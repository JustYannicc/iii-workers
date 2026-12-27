# audible

A person's Audible account as functions: their library with listening progress, pre-orders, the catalogue with prices and credit eligibility, their wishlist, their membership and credit balance, buying a title with a credit or the card on file, returning one, and a playable copy of a book they own put into iii's [`storage`](https://github.com/iii-hq/workers/tree/main/storage). Changes arrive as events: a new book, a released pre-order, a wishlist title on sale.

Audible has no public API. This worker speaks the one Audible's own apps use, which community clients ([mkb79/Audible](https://github.com/mkb79/Audible), [Libation](https://github.com/rmcrackan/Libation), [audible-rs](https://github.com/mkb79/audible-rs)) have followed for years. Each function acts as an account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect), signed in as a device of the person's Amazon account; the worker never holds a token.

**What it is for:** a person's own use of their own Audible account, as they would use Audible's app. Copies are of books that account bought, for that person's own listening, kept in their own storage; nothing is published, shared or redistributed.

## Install

```sh
iii call compose::add worker=audible
iii call compose::add worker=connect
```

It needs iii's `storage` worker for copies, and `state` and `cron` for the events. The credit balance and returns go through Audible's website, as the account, with [`web-sessions`](https://github.com/JustYannicc/iii-workers/tree/main/workers/web-sessions) and iii's `browser` (`iii call compose::add worker=web-sessions`), with Connect keeping the web session. Buying and returning need iii's `approval-gate` with receipts ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)), with both functions in its `always_ask`. An engine that wants a yes before an agent's copy puts `audible::book::download`, `audiobook-feed::books::add` and `audiobook-feed::sync` in its gate's `always_ask`. Without that, in mode `full` with no floor, an agent can copy. A copy costs nothing and reaches nobody; it only uses the person's storage and their Audible account's goodwill.

## Quickstart

```sh
iii call audible::library::list status=unfinished
# { "items": [ { "asin": "B0EXAMPLE1", "title": "…", "percent_complete": 42.5, "seconds_left": 31200, … } ] }

iii call audible::book::get asin=B0EXAMPLE3
# { "title": "…", "narrators": ["…"], "runtime_minutes": 612, "price": { "credits": 1, "lowest": { "amount": 9.95, "currency": "EUR" }, … }, "owned": false }

iii call audible::book::download asin=B0EXAMPLE1
# { "status": "working", "stage": "download", … }   later, the same call:
# { "status": "done", "file": { "bucket": "media", "key": "audible/personal/us/B0EXAMPLE1/book.m4b" }, "chapters": [ … ], … }
```

## Configuration

Every setting changes while the worker runs, with `configuration::set` on the entry `default-audible` in the default Compose namespace (`audible` when started directly).

| Setting | Default | For |
| --- | --- | --- |
| `pageSize` | 20 | Items on one page of a list when the caller does not say; a library list over several marketplaces holds up to this many from each |
| `bucket`, `prefix` | `media`, `audible/` | Where copies go: `<bucket>/<prefix>id/<account_id>/<marketplace>/<asin>/`. After a change, books copied before stay where they were and are copied again when asked for |
| `maxDownloadMb` | 4096 | The largest book copied, in MiB (1,048,576 bytes) |
| `waitSeconds` | 20 | How long `audible::book::download` waits before answering `working` |
| `checkEveryMinutes` | 60 | How often the library, orders and wishlist are checked for events, on a five-minute schedule; 0 never |
| `watchAccounts` | `[]` | The accounts checked, by name; empty checks the default account |
| `eventAttempts` | 5 | Tries an event whose raise may have landed gets before the check gives it up (`gave_up`); a refused raise is tried without bound |
| `reachHours` | 24 | How long the marketplaces an account reaches are remembered before they are asked again ([Accounts](#accounts)) |

### Audible's website

**App and website sign in separately.** A working library read confirms the app login only. For credits and returns, open Audible in **Connections**, choose the app account and the marketplace for website sign-in, and sign in through Amazon. Amazon sends you back to Audible, and the website turns **Connected** by itself. If it doesn't, press **I'm signed in**. The person signing in must check that they chose the right Amazon account. Connect records their choice and cannot verify who signed in.

**Keep the app login.** Upgrade Connect and Audible together. Connect links the website to the app account's ID. Renaming the app leaves the website name and link intact. Pass the current app name for approvals and library checks. Audible asks Connect for the linked website on each call. If the link is absent or sign-in is pending, the call stops with `NeedsPerson` before opening a page. Matching names never establish a link. For an older unpaired website login, remove only that website entry in Connections, then choose the intended app account and sign in to the website again.

What the worker does on Audible's website (the credit balance, returns), it does through `web-sessions`, which acts on the pages, while Connect keeps the signed-in session; the worker never holds it. The website is one site, `audible` in web-sessions, the worker's own name, with a `web_session` service `audible` that the worker registers with Connect, where a site's web accounts are kept under a service of the site's own id; neither needs a pin. Connect draws that service on the Audible row (`connecting.part_of`), so a person sees one Audible.

**One site, every marketplace.** The site's origins are every marketplace's website (`www.audible.com` first, then `.co.uk`, `.de`, `.fr`, `.ca`, `.com.au`, `.in`, `.it`, `.es`, `.co.jp`, `.com.br`) and the Amazon each signs in through (`www.amazon.<same ending>`), which `sign_in_at` pairs. A credit read, a return's preview and a return go to the website of the call's `marketplace`, `us` unless given, taken from a fixed map in `src/web.ts` and never built from a caller's words; an approved return runs only on the website it was approved for.

**Signed in per marketplace, when it is needed.** Each marketplace's website keeps its own sign-in, so the linked website account records which websites it was signed in on. Nothing is asked up front: the website is needed only when a credit read or a return needs it, and a call on a marketplace's website the account was never signed in on fails with `NeedsPerson` (`why: "never_signed_in"`) before any page is opened, its `fix` naming that website. The person signs in there once, by hand, through that marketplace's Amazon; the other marketplaces stay as they were.

The paths and selectors are taken to be the same on every marketplace's website.

| Environment | Default | For |
| --- | --- | --- |
| `AUDIBLE_API_URL` | unset | For a proof against a stand-in of Audible's API on this machine: its address, plain HTTP to `127.0.0.1` or `localhost` with a port. Every marketplace then goes to it, and it is the service's one store, which connect takes only while its own `CONNECT_AMAZON_API_URL` stand-in mode is on. With anything else the worker still starts, logs once that the setting is wrong, does not register the service with Connect, and every function that calls Audible's API fails with `ServiceUnavailable` saying `AUDIBLE_API_URL` is not a stand-in on this machine, sending nothing anywhere; the website's functions do not use it. |
| `AUDIBLE_WEB_URL` | unset | For a proof against a stand-in of Audible's website on this machine: the site is then that one origin, every marketplace goes to it, and web-sessions takes it only with its `WEB_SESSIONS_ALLOW_LOOPBACK` |

The pages and selectors in `src/web.ts` follow Audible's help pages (Account details: Credits summary, Purchase history, "Return this title") and have not been checked against a signed-in page. Which Amazon each marketplace's website signs in on (`sign_in_at`) follows the domains' pattern and has not been checked either; a wrong pair fails safe, since the sign-in lands on an Amazon outside that website's family, the session holds nothing for it, and calls there answer `NeedsPerson` rather than sending anything. A page that looks otherwise fails with `PageChanged` at the step that did not find what it looked for, and the fix is in `src/web.ts`. For a return, which steps stop before anything is returned matters:

- **Nothing is returned:** the purchase's row, its title and amount, the Return button, the reason's list, the refund the form shows and the confirm button. A `PageChanged` from any of these comes before the confirm click, the step marked `commits`.
- **It may have gone through:** anything after the confirm click, such as the confirmation, and a return that web-sessions did not answer within three minutes. That is `MaybeDone`; the worker then reads the library back. The book gone from it is a return (with an empty `confirmation`); still there, or with a library that cannot be read, the `MaybeDone` stands: check the library later, and never ask again as if nothing happened.

### Accounts

**One Audible row, signed in with Amazon.** The worker registers the service `audible-app` with Connect as an Amazon device sign-in (`auth.type: "amazon_device"`), as Audible's iPhone app registers: the person presses **Sign in with Amazon** on the Audible row, enters the code Amazon shows, and is asked nothing else, no store and no key. Connect keeps the device's tokens and key; the worker never sees them. The id is `audible-app`, not `audible`: `audible` is the website's `web_session` service (above), drawn on the same row.

**Marketplaces are the worker's.** One Amazon sign-in reaches every Audible marketplace, each its own store: `us` (`api.audible.com`), `uk` (`.co.uk`), `de`, `fr`, `ca`, `au` (`.com.au`), `in`, `it`, `es`, `jp` (`.co.jp`) and `br` (`.com.br`). The list is fixed in `src/service.ts`, and Connect sends only to the stores it names. Every function that asks Audible takes an optional `marketplace` from that list, which Connect turns into the store's host; a call about one title, one list or the account goes to the marketplace named, `us` unless given. Library items, products, wishlist items, orders and purchases say the `marketplace` they were read in, so a caller passes it on: a book is downloaded, bought, returned or read again in its own marketplace.

**Which marketplaces an account reaches** is found, not asked: `audible::library::list` without a `marketplace`, and the check behind the events, ask each marketplace's library for one book (`GET /1.0/library?num_results=1`). A marketplace that answers with a book is reached; one that does not know the account (403 or 404) or holds none is not, and none reached is `us`. What was found is kept in `state` (scope `audible.reach`, per account) for `reachHours`, then asked again, so a person's first book in another marketplace shows within that time. A marketplace that refuses for another reason is left out of that one call, and nothing is kept, so the next call asks all of them again: `audible::library::list` names it under `left_out` with its status, the check behind the events leaves what it saw there as it was, and the wide event has `refused_<marketplace>`. When every marketplace refuses, the call fails. Audible's limit, an outage, an answer that cannot be read, a sign-in the person must renew or Connect not answering fails the call as what it is, and keeps nothing.

**Lists over several marketplaces.** `audible::library::list` without a `marketplace` reads the page asked in each reached marketplace and merges them, newest purchase first: `page` and `limit` apply in each marketplace, so a page holds up to `limit` books from each, and the list ends when a page comes back with fewer than `limit` books from every one. The other lists (the catalogue, the wishlist, orders) read one marketplace, `us` unless given.

## Functions

| Function | Input | Returns |
| --- | --- | --- |
| `marketplace` is one of `us`, `uk`, `de`, `fr`, `ca`, `au`, `in`, `it`, `es`, `jp`, `br`; `us` unless given, but where a row says otherwise. |

| Function | Input | Returns |
| --- | --- | --- |
| `audible::library::list` | `{ account?, marketplace?, limit?, page?, status?: all \| finished \| unfinished }`; without `marketplace`, every marketplace the account reaches, merged ([Accounts](#accounts)); with a status it reads on through the library until the page is full | `items`: books with `marketplace`, `finished`, `percent_complete`, `seconds_left`, `kind` (owned, plus, free), `purchased_at`, `returnable`; `left_out`: marketplaces that refused this call, with `status` and `reason`, only when there are any |
| `audible::library::get` | `{ account?, marketplace?, asin }` | One of those |
| `audible::progress::get` | `{ account?, marketplace?, asins }` (up to 25) | `positions`: `{ asin, position_ms, updated_at }`; a book never opened is left out |
| `audible::orders::list` | `{ account?, marketplace?, preorders? }` | `orders` of about six months: `asins`, `marketplace`, `ordered_at`, `preorder`, `state` |
| `audible::catalog::search` | `{ account?, marketplace?, keywords?, title?, author?, narrator?, sort?, limit?, page? }` | `products` with `marketplace`, `price` and `in_plus_catalog`, `total` |
| `audible::book::get` | `{ account?, marketplace?, asin }` | The title in full: authors, narrators, length, series, summary, rating, `price` (`credits`, `list`, `lowest`, `on_sale`), `in_plus_catalog`, `marketplace`, `owned` |
| `audible::wishlist::list` | `{ account?, marketplace?, limit?, page? }` | `items` with prices and `marketplace`, `total` |
| `audible::wishlist::add`, `audible::wishlist::remove` | `{ account?, marketplace?, asin }` | `{ asin, wishlisted }`; repeating either changes nothing. A title added again counts as newly added: the worker cannot read when it was first added |
| `audible::account::get` | `{ account?, marketplace? }` | `marketplace`, `membership` (plan, status, next bill and credit) |
| `audible::credits::get` | `{ account?, marketplace? }`: that marketplace's website, `us` unless given | `{ credits, marketplace }`, read off Audible's website |
| `audible::book::buy` | `{ account?, marketplace?, asin, title, pay: { with: "credit", credits } \| { with: "card", price } }` | `{ asin, marketplace, title, paid, order_id? }` |
| `audible::returns::preview` | `{ account?, marketplace?, asin, reason }`: that marketplace's website, `us` unless given | `{ account, asin, marketplace, title, paid, reason, refund: { amount, currency } }`: the account it used, the purchase as Audible's purchase history shows it, and the refund its return form shows; returns nothing |
| `audible::book::return` | `{ account, marketplace?, asin, title, paid, reason, refund }`, from the preview | `{ asin, title, returned, confirmation, amount_confirmed }`: `amount_confirmed` false when Audible's confirmation names another amount than the approved one |
| `audible::book::download` | `{ account?, marketplace?, asin, wait_seconds?, fresh? }` | `status: done` with `file`, `cover`, `chapters`, `runtime_ms`; or `status: working` with `stage` |
| `audible::progress::set`, `audible::collections::list`, `audible::collections::add`, `audible::collections::create`, `audible::collections::remove`, `audible::stats::get`, `audible::plus::add`, `audible::plus::remove`, `audible::library::mark-finished`, `audible::book::rate` |  | Refuse with `NotOffered`: in the API, not built yet |
| `audible::bookmarks::list` |  | Refuses with `NotOffered`, naming the other route that will serve it |

**Buying.** Audible places an order the moment it is asked; there is no quote to confirm. So `audible::book::buy` takes the exact title and the cost (`price.credits` or `price.lowest` from `audible::book::get`), and the person approves exactly that in approval-gate: the function is in its `always_ask`, so an agent's call waits for the person in every mode, and `audible::book::buy::describe` gives them one line (the title, the account, the cost). The handler first spends the receipt the gate keeps for that person's allow of exactly these arguments, once ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)); a standing allow, a grant or mode `full` leaves none, so nothing is bought (`NeedsPersonApproval`). Then it reads the title from Audible again and spends nothing when the title, the credit or the price differs (`PriceChanged`), the title is owned, a credit cannot buy it or Audible does not sell it here (`CannotBuy`); the approval is used up then, and the person approves again. Stock `approval-gate` keeps no receipts yet, so until it does every purchase is refused with `NeedsPersonApproval` (`gate_without_receipts`).

**Returns.** Audible takes a book back only on its website. `audible::returns::preview` runs the return's steps as the account: it reads the purchase's row in the purchase history (its title and what was paid), clicks Return and chooses the reason, which only open the return form and change nothing anyone else sees (`prepares`), reads the refund the form shows, and stops before the confirm click. `audible::book::return` takes exactly what the preview answered, the account by name included, so the person approves which account, the title, what comes back and why; `audible::book::return::describe` says it in one line: the title and ASIN, the marketplace, the account, that it leaves the library, and what comes back. A return gives a credit or money back rather than spending one; it is marked `onBehalf: "spends"` all the same, as that is the mark that requires the person's approval of exactly the call. It spends the person's approval first, as buying does, then builds its write with web-sessions' `approvedWrite` from that proof and from its own arguments, and runs the same steps: web-sessions reads both previews again, the refund right before the confirm click, and clicks it only if the pages show exactly what the person approved. Anything else is `NotAsAgreed`, with nothing clicked: preview again and ask again. web-sessions cannot know that a person approved anything; the approval is this worker's to check, and it is.

**Copies.** `audible::book::download` asks Audible for a download licence as the account, streams the file it names to disk, opens its voucher with the account's device registration (from connect's `connect::accounts::device`), decrypts the audio in place without encoding it again, and puts it into storage as an M4B with its chapters, beside `cover.jpg` and `copy.json`. A copy already there comes back at once. A long book takes minutes: the call answers `working` after `wait_seconds`, and the same call again joins the copy under way. Copies under way live in the worker's memory; a restart cuts them and the next call starts over. A copy that failed is answered from memory for ten minutes, so a caller that only asks with a short wait still learns why; `fresh: true` tries again at once. A description whose audio has since been deleted from storage does not count: the copy is made again. A file Audible serves without DRM is stored as it comes. A copy is of one book for one account in one marketplace, the account by Connect's `account_id` (which a rename or a sign-in again keeps, and which the answer carries beside the account's name now), and is kept under all three at `<prefix>id/<account_id>/<marketplace>/<asin>/`: another account, or the same account in another marketplace, never joins a copy under way, is answered its failure or is served one from storage, and copies its own. A call naming no account uses the default account's copy, and a renamed account keeps its copies. Removing an account and connecting it again makes a new id, whose copies are made again. An account Connect gives no id for (a Connect from before ids) is not copied (`failed`). Copies from earlier layouts are never read: at `<prefix><asin>/` nothing says whose they were, and at `<prefix><account name>/<marketplace>/<asin>/` the name may since be another account's. The book is copied again under its own key, and the old files stay in storage, where a feed that recorded them still finds them.

**Its own download, as a stopgap.** A book is hundreds of megabytes, and iii's `web::fetch` hands a body back in its answer, at most 5 MiB, truncating larger ones. So the book is fetched here, with the same address guard (`address-guard`: HTTPS only, no private or local address, every redirect checked) and a size limit, and streamed to disk, into a folder only the worker's own user may open (0700, each file in it 0600, whatever the umask), removed when the copy ends; the cover, a few kilobytes, goes through `web::fetch`. A `web` that streams a large file into `storage` is a change offered to iii ([docs/upstream.md](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md#web-fetch-a-large-file-to-storage-streamed)); when it is there, the book goes through it and this path goes.

**The device facts are credential material.** A download's voucher is sealed for the account's device registration: customer id, device serial number and device type. With them, the worker opens a book's voucher into that book's key. So they are treated like a credential: the worker asks connect for them only to open a voucher, keeps them and the key in memory for that copy alone, never returns them from a function, never puts them on a wide event or a log line, and keeps every payload out of traces. Connect answers them to this worker alone (`NotOwner` for any other), denies them to agents, and keeps them out of its traces; when it does not answer them, a download fails with `no_device`, and the tag of connect's failure goes on the copy's wide event only.

**Events.** `audible::on-purchase`, `audible::on-preorder-arrived` and `audible::on-wishlist-sale` come from a check every `checkEveryMinutes` of each marketplace each watched account reaches, which keeps what it saw in each in `state` (scope `audible.watch`). Each event names its `marketplace`. The check, the schedule's function, runs only on a tick the engine delivered (its invocation names the cron observer, which no caller can): a direct call, with or without a tick of the caller's making, does nothing, since a check raises `audible::on-purchase` and that starts copies. The first check of a marketplace records what is there and raises nothing, also when an account starts to reach a marketplace it did not before. A marketplace that refuses is left out of that check and what was seen there stays, so what changed meanwhile is raised once at the next check that reads it. While Connect does not answer, or does not have this worker's service (which it learns when the worker starts), no check begins: that is said once, and the next tick, five minutes later, asks again. An account that cannot be checked, such as one whose sign-in ended, is said once too, and again when it works; every check's wide event has it as `failed_<account>`. Each event is raised through the engine on its own: one that fails holds nothing after it. What a check saw is recorded whatever its raises answer, and a raise that failed stays due (`due` in that record, by `purchase/<marketplace>/<asin>`, `arrived/…` or `sale/…`, with its tries) and is raised again at the next check while it still applies: the book is still in the library, or the title is still on the wishlist, on sale and cheaper than the price it dropped from, which a sale still due keeps. A failed raise is said on the check's wide event as `not_raised`, with the engine's code. A raise that may have landed (`TIMEOUT`, a lost answer) counts a try; after `eventAttempts` tries the check gives the event up for good and says `gave_up` with its id. A raise the engine refused (`FORBIDDEN`, `function_not_found`) never landed, counts nothing, and stays due until the engine takes it. So an event arrives at least once, except one given up on, which is always said: observers can deduplicate purchases and arrivals by `account`, `marketplace` and `asin` while the account name stays the same. A retry after a rename carries the new name, so observers that keep a deduplication history must update the name there too. When a different account takes the old name, start a separate history for it.

**Account changes and upgrades.** Marketplace discovery and event history use Connect's `account_id` (`reach/id/<account_id>` and `seen/id/<account_id>/<marketplace>`). A rename keeps both. Update any names in `watchAccounts` after a rename. Removing an account and reusing its name starts fresh. Each library listing and check resolves the default once and uses the selected name for its requests. Connect still routes requests by name, so avoid reassigning a name during a read.

Older records keyed by name remain unread because a name alone cannot identify the account that wrote them. The first check after upgrading records a fresh baseline without raising events. Events still pending in the old records and changes since the previous check will be missed. Compare the library, orders and wishlist with what observers handled to catch up. Once you have reconciled those changes and no longer need to roll back, you can delete the old `seen/<name>` and `seen/<name>/<marketplace>` records in `audible.watch` and `reach/<name>` records in `audible.reach`. Keep the new ID-based records. With an older Connect that supplies no account ID, library reads skip the marketplace cache and scheduled checks fail for that account.

### Behind the watching layer

The service is `audible` in [`watching`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching), so books stand beside what a person watches. A book's id there is its marketplace and ASIN, such as `de/B000000001`, since one account reaches several marketplaces.

- `watching::lists::list` has the wishlist of each marketplace the account reaches, which `watching::list-items::add` and `remove` change, and the books begun.
- `watching::history::import` with `service=audible` brings every book of the library that was begun or finished into the history, podcasts Audible keeps there among them. Audible keeps no single sittings, so a book is one play that stands where listening stopped, and importing again moves that play on. A finished book the person begins again, once Audible calls it unfinished, is a play of its own, and the one that ended keeps its date; opened again while Audible still calls it finished, its play moves to that day. A book Audible gives no time for is left out, and their number is on the call's wide event (`undated`). Each account is a viewer of its own, by its id at connect. Name the person's own under `my_viewers` in the settings of `watching`, as `watching::history::list` shows them, when more than one is connected or when that setting already holds a name of any service, such as a Plex one: from the first name on, only the names in it count. An account removed from connect and connected again has a new id, so the next import brings its books a second time, under that id: put the new id beside the old one in `my_viewers`, and what is finished counts again. Books given back and loans that ended are not in the library, so they are not brought in any more.
- `watching::progress::get` says where the person is; a finished book with no position is finished at 0.
- `watching::subscriptions::list` has the membership while it runs.
- Setting a position and marking a book finished refuse with `NotOffered`, as `audible::progress::set` and `audible::library::mark-finished` do, and so does what came out from authors and series the person follows.

## What Audible's app does, and where it is here

| In Audible's app | Through the API: 12 built, 10 refusing until built | Needs another route: 3 built through the website, 1 refusing | Not possible: 1 |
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
| Credit balance |  | `audible::credits::get`, built: Audible's credits page, through web-sessions (the app API has no balance) |  |
| Return a book |  | `audible::returns::preview`, `audible::book::return`, built: Audible's purchase history, through web-sessions (Audible returns only on its website) |  |
| Bookmarks, notes, clips |  | `audible::bookmarks::list`: connect signing requests to `cde-ta-g7g.amazon.com` |  |
| Download a title offered only with Widevine |  |  | `audible::book::download` fails with `not_licensed`: Widevine licences go only to an Android device registration |

Every function marked not built, and bookmarks, refuse with `NotOffered`, naming their route.

**Events, 3:** `audible::on-purchase`, `audible::on-preorder-arrived`, `audible::on-wishlist-sale`.

Playing audio is a player's job: a copy in storage plays anywhere, and [`audiobook-feed`](https://github.com/JustYannicc/iii-workers/tree/main/workers/audiobook-feed) serves it to podcast apps.

## Needs from Connect

Connect signs in to Amazon as a device, sends to the fixed list of stores, and answers the device's facts; what this worker still needs from it:

1. **ADP request signing for a second address**, `cde-ta-g7g.amazon.com`, where bookmarks live: it refuses the access token and wants each request signed with the device key (`x-adp-token`, `x-adp-alg`, `x-adp-signature` over method, path, date and body).
2. **Importing an existing registration** (an audible-cli auth file's fields, by reference), so a person who already registered a device does not sign in again. Registrations made before October 2026 with the old device profile still read but are refused download licences ([mkb79/Audible#909](https://github.com/mkb79/Audible/issues/909)): those need one new sign-in for copies.
3. Header names with an underscore in `api.headers`: the apps send `device_idiom: phone` with a licence request. Whether licences need it is not known.

## Failures

Every function can fail with connect's `AccountNotFound`, `SignInRequired` (both carry `sign_in_url`), `ServiceUnavailable`, `AnswerTooLarge`, or `ServiceRefused` (Audible's status, with connect's words for it, never Audible's own) and `UnexpectedAnswer`. `audible::book::buy` adds `PriceChanged`, `CannotBuy` and `NeedsPersonApproval`, in all of which nothing was bought. What goes through Audible's website (`audible::credits::get`, `audible::returns::preview`, `audible::book::return`) adds web-sessions' failures: `NeedsPerson` (the account's web session needs its person, or was never signed in on that marketplace's website, `why: "never_signed_in"`; show its `fix`, never retry), `PageChanged`, `NotAsAgreed`, `TooFast`, `NotAllowed`, `SiteUnavailable`, `RouteUnavailable` and `UnknownSite`. `audible::book::return` adds `NeedsPersonApproval`, and `MaybeDone` for a failure past its confirm click with the book still in the library, or a library that cannot be read, after which the return may have gone through. `audible::book::download` adds `DownloadFailed` with a `reason`: `not_owned`, `not_licensed` (Audible refused, or offers only Widevine), `no_device`, `unreadable`, `unavailable` (storage), `too_large` or `failed`. Its `message` is one fixed sentence per case, written in `src/copy-failures.ts`: never a download address, a server's answer, Audible's own words or bytes of the file, since callers keep it (audiobook-feed shows it on a book). A licence Audible refused carries `denied`, its `rejectionReason` codes where they are ones the community clients have seen (`ContentEligibility`, `RequesterEligibility`, `GenericError`, `CustomerThrottled`), else `other`; Audible's message is dropped. What helps find out more and holds none of that (a status, a size, the DRM when it is a known one, where decryption stopped) goes on the copy's wide event.

## Permissions

Reads, the credit balance and a return's preview are open to agents; a copy waits for the person's yes, and the wishlist is the person's own list, so an agent may change it; setting a position, marking finished, rating, Plus titles and collections refuse until they are built; and buying and returning run only on the person's approval of exactly that call, once ([iii-permissions.yaml](https://github.com/JustYannicc/iii-workers/blob/main/workers/audible/iii-permissions.yaml)). The worker keeps every function's input and output out of the engine's traces: they are a person's library and purchases.

## Observability

Each invocation is one wide event with the account, Audible's status, and what the call was about (`audible.asin`, counts, the stage of a copy), never a token, a voucher or a key.

## Files

| File | For |
| --- | --- |
| `src/contracts.ts`, `src/contracts/` | Every function's contract (`audible/contracts`); `contracts/purchased-book.ts` (`audible/purchased-book`) is the book `audible::on-purchase` hands on, for a worker whose console page needs contracts without Node |
| `src/service.ts` | Where the API lives, the marketplaces and their stores, the Amazon device sign-in connect makes |
| `src/reach.ts` | Which marketplaces an account reaches, found and kept in `state` |
| `src/answers.ts` | Audible's answers and how they become this worker's shapes |
| `src/library.ts`, `src/store.ts`, `src/membership.ts`, `src/purchase.ts` | The library, positions and orders; the catalogue and wishlist; the membership; buying |
| `src/web.ts`, `src/returns.ts` | Audible's website as one web-sessions site over every marketplace, and the steps on it; the credit balance and returns |
| `src/download.ts`, `src/copies.ts`, `src/files.ts`, `src/copy-failures.ts` | A copy: licence, download, decryption, storage; the copy outliving its call; the fixed sentence of each way it can fail |
| `src/aaxc.ts`, `src/voucher.ts` | AAXC decryption in place, and opening a licence's voucher |
| `src/device.ts` | The device facts asked of connect |
| `src/watch.ts`, `src/look.ts`, `src/raises.ts` | The check behind the events: what it reads, what changed, raising each and what stays due |
| `live/stand-in.ts`, `live/amazon.ts`, `live/prove-device.ts`, `live/observers.ts` | The proof of an account signed in with Amazon, end to end on a throwaway engine, against stand-ins only: one process serving a stand-in of Amazon's device API and one of Audible's API on loopback, which takes only the tokens the Amazon side issued and seals vouchers for the device that registered; and the proof, which signs in on Connect's own pages (a link to its start page, then the page's own form posted with its Origin), plays the person entering the code, lists, reads and copies a book, and looks for the device's secrets in every log. Before signing in it asks the engine for observers on `connect::request-secret` and `connect::accounts::device`, which must be refused (`NOT_OBSERVABLE`), and on `connect::request` as a control; after the copy it shows the control saw the ordinary reads and never the licence, that neither the control nor the download's trace in `engine::logs::list` holds the voucher, the device's serial or the customer id, and that the licence went through `connect::request-secret`. It does not remove the account: Connect takes that only from the Connections page in iii's console, which a script cannot be without posing as it, so removal deregistering the device at Amazon is checked by hand there. Run connect with `CONNECT_AMAZON_API_URL` and the worker with `AUDIBLE_API_URL` and `AUDIBLE_ALLOW_PRIVATE_CONTENT=1` pointing at it, all the host's, never a caller's; the header of `live/prove-device.ts` has the steps |
| `live/website.ts`, `live/prove-web.ts` | A stand-in of Audible's website on loopback, and the proof of the credits and returns through web-sessions, Connect and iii's `browser` on a throwaway engine: run the worker with `AUDIBLE_WEB_URL` pointing at it (its one site is `audible`), and web-sessions with `WEB_SESSIONS_ALLOW_LOOPBACK=1`. It links the app account with a key (`live/prove-steps.ts`), which an Amazon device sign-in does not take, so it does not run as it is |
| `tests/` | Every function against connect's stand-in; a copy end to end with a stand-in download server and storage, on a chaptered M4B encrypted as Audible serves it |
