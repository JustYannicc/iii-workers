# audiobook-feed

Your audiobooks as private podcast feeds: one per book and one for the whole library, served from the engine's own [`http`](https://github.com/iii-hq/workers/tree/main/http) worker, so any podcast app on your network plays the books you own. It is built on primitives: [`audible`](https://github.com/JustYannicc/iii-workers/tree/main/workers/audible) lists the library and makes each book's playable copy in iii's [`storage`](https://github.com/iii-hq/workers/tree/main/storage); this worker records which books are in the feeds and serves them. The copies are ordinary files in storage, so the feed is one way to reach them, not the only one.

**What it is for:** listening yourself to the books your own account bought, in the podcast app you already use. It serves each feed only to whoever holds that feed's token, on a private network, and publishes, shares or redistributes nothing.

## Install

```sh
iii call compose::add worker=audiobook-feed
iii call compose::add worker=audible
```

It needs iii's `storage`, `http`, `state` and `cron` workers, and an Audible account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect). An engine that wants a yes before an agent's copy puts `audible::book::download`, `audiobook-feed::books::add` and `audiobook-feed::sync` in its gate's `always_ask`. Without that, in mode `full` with no floor, an agent can copy. A copy costs nothing and reaches nobody; it only uses the person's storage and their Audible account's goodwill.

## Quickstart

```sh
iii call configuration::set '{"id":"default-audiobook-feed","value":{"privateAddress":"https://<engine>.<tailnet>.ts.net"}}'

iii call audiobook-feed::books::add asin=B0EXAMPLE1
# { "asin": "B0EXAMPLE1", "status": "copying", … }   minutes later, the same call:
# { "asin": "B0EXAMPLE1", "status": "ready", "feed": "https://<engine>.<tailnet>.ts.net/audiobooks/books/B0EXAMPLE1/feed", … }
```

Then open **Audiobooks** in iii's console, press **Copy address** on the book and paste it in your podcast app. The address holds the feed's token, so it opens your book: making one is for you, not an agent, and `agent-guard` denies `audiobook-feed::feeds::mint` and `audiobook-feed::feeds::revoke` to agents by default. The same from a terminal:

```sh
iii call audiobook-feed::feeds::mint asin=B0EXAMPLE1
# { "feed": "B0EXAMPLE1", "address": "<privateAddress>/audiobooks/books/B0EXAMPLE1/feed", "token": "…", "token_id": "…", "with_token": "<address>?key=…" }
```

Add the `address` in the podcast app with the `token` as the password (any username), or `with_token` for an app that takes only an address. The token is shown this once. A feed that has one refuses another: `replace=true` replaces it, which ends the old one for every app that uses it, or `audiobook-feed::feeds::revoke` to close that feed. Without `asin`, both act on the library feed.

## Configuration

Every setting changes while the worker runs, with `configuration::set` on the entry `default-audiobook-feed` in the default Compose namespace (`audiobook-feed` when started directly).

| Setting | Default | For |
| --- | --- | --- |
| `privateAddress` | empty | The address podcast apps reach the engine's `http` worker at on a private network: an HTTPS tailnet name, a local name or a private address. A public name is refused, and nothing is served while one is set, except a name of your own domain that the worker's environment names in `AUDIOBOOK_FEED_PRIVATE_NAMES`, which counts as private ([Keeping it private](#keeping-it-private)). Empty: the http worker's own address, which works only on its machine |
| `copy` | `new` | `new`: copy each book `audible::on-purchase` reports. `all`: every book in the library, a large download the first time. `none`: only books added by hand. Plus titles are never copied by themselves |
| `account` | empty | The Audible account copied from, by its name in connect: the one it is stored under, or the one Connections shows. Empty: the default for `all` and for books added by hand, and with `new` or `all` also the purchases `audible` reports for any account it watches |
| `parallelCopies` | 2 | Books a sync copies at a time; the rest wait for the next sync. A new purchase and a book added by hand start at once, whatever is under way |
| `checkEveryMinutes` | 60 | How often the sync runs; every five minutes while a copy is under way, or while the audible worker or Connect does not answer. It tries failed copies again after an hour and, with `copy: all`, reads the library for missing books. The five-minute tick, the schedule's function, runs a sync only on a tick the engine delivered: a direct call does nothing, since agents are denied `audiobook-feed::sync` itself |
| `importBuckets` | `["media"]` | The storage buckets `audiobook-feed::books::import` may take files from; any other is refused without a word of what is in it. Empty: nothing can be imported. `media` is the one `audible` puts copies into unless its `bucket` setting names another |
| `title` | `Audiobooks` | The library feed's title |
| `waitSeconds` | 20 | How long `audiobook-feed::books::add` waits before answering `copying` |

`copy: new` relies on `audible`'s check watching the same account (its `watchAccounts` setting).

### Keeping it private

- **A token per feed.** The library feed and each book's feed have their own token, minted by this worker (`audiobook-feed::feeds::mint`): 32 random bytes, shown once to whoever mints it, kept only as its SHA-256 in iii's `state`, compared in constant time. A feed answers `401` without its token, and a book's token opens that book's feed and nothing wider. `audiobook-feed::feeds::revoke` closes one feed and leaves the others open. iii cannot tell a person calling a function from an agent calling it, and this worker's `iii-permissions.yaml` is not loaded at runtime, so what keeps minting from agents is `agent-guard`'s default deny list, which names both functions. No other function or answer holds a token.
- **The feed's token stays in the feed's address.** Each audio, cover and chapters address in a feed carries a token for that one file instead (`?f=<feed>&t=…`), derived from the feed token's kept hash: a file address that leaks opens that file, and revoking or replacing the feed's token closes it too. A file route also takes the feed's token as a Basic password, for an app that sends it with every request. **The files are as secret as `state` is.** A file token is keyed by the kept hash, which sits in `state`, and any worker or caller that can read `state` can read that hash. So whoever can read the engine's `state` can derive every file token and fetch every book; whoever can read its `storage` has the files anyway. Agents are denied `state::*` and `storage::*` by `agent-guard`, but other workers are not, and iii does not gate `state` by caller. The feeds themselves still need their tokens, which no hash gives back.
- **A private address.** `privateAddress` must be a name or address a private network reaches: a tailnet name, a local name, a private address. A name of your own domain that leads only into the private network counts once the worker's environment names it, `AUDIOBOOK_FEED_PRIVATE_NAMES=books.example.com` (comma separated for several): a name does not show where it leads, so that is the operator's word, and no setting can change it. With a public one set, every route answers `503`. A request addressed to a public name is turned away too (`403`), though a client chooses its Host header, so the tokens are what keep the feeds: the address checks keep a deployment from publishing them by mistake. A Tailscale Funnel name is a tailnet name made public: never Funnel the engine's http port. Give podcast apps HTTPS on the private network, such as a [Tailscale Serve](https://tailscale.com/kb/1312/serve) name.
- **A book, not a podcast.** Every feed says `podcast:medium` `audiobook`, so an app that knows the difference keeps books apart from shows.
- **Never listed.** Every feed says `itunes:block` and `podcast:locked`, so a directory handed an address does not list it.

**How a podcast app gives a feed's token.** As the password of HTTP Basic authentication, where the app asks for a username and password when adding a feed by address (AntennaPod, Podcast Addict and Apple Podcasts do): then it is in no address, so in no history or log of addresses. Otherwise as `?key=` in the feed's address. Either way the feed's files carry their own tokens, so no app needs the feed's token on them.

**Which podcast apps work.** The app must fetch the feed and the audio from your own device:

| App | Fetches from | Works on a private address |
| --- | --- | --- |
| AntennaPod | the device | yes |
| Podcast Addict | the device | likely; mark the podcast private |
| Apple Podcasts (Follow a Show by URL) | the device, as far as Apple says | probably; use HTTPS |
| Overcast, Pocket Casts, Castro | their own servers | no |
| Snipd | the feed and cover from its own servers, the audio from the device | no: it cannot read the feed |

## Console page

An **Audiobooks** page in iii's console, on a phone too: every book with its authors, chapters, length and state (ready, copying, failed and why, taken out), found by title or author, newest first or by title.

- **Copy address** on a ready book makes its feed's address, with the token in it, and puts it on the clipboard. The page shows it until you press **Done** or leave, each book's beside the others', and nobody can show it again: it is not in the page's own address, the browser's storage or a log, and no other worker can observe `audiobook-feed::feeds::mint`.
- A feed has one address at a time. Where a book has one already, the button is **Replace address** and asks first, since a podcast app that uses the old one can't load the feed until it has the new one. The worker itself refuses a second one that did not ask, so an address made in another tab or a terminal meanwhile is not replaced without the question.
- **Close address** ends an address without a new one, and asks first too.
- An address that is closed or replaced goes from the page: closed anywhere, at once; replaced in another tab or a terminal, when the page next reads the books, at the latest when you come back to it. While a book is taken out or being copied again, or the feeds are off for a public private address, its address is hidden, and it is back when it opens again. When the private address changes, the page shows the address at the new one and asks to copy it again.
- The feed with every book has the same buttons in a tab of its own, **All in one feed**, and always asks.
- While no private address is set, or the one set is public, the page says so and what to set.

Nothing is made, replaced or closed while the console is disconnected from the engine. `pnpm --filter audiobook-feed build:ui` builds the page into `ui/dist`, which `audiobook-feed::ui-content` hands to the console.

## Functions

| Function | Input | Returns |
| --- | --- | --- |
| `audiobook-feed::books::list` | `{}` | `books`: each with `status` (`copying`, `ready`, `failed`, `skipped`), `feed` when ready, `reason` when failed; `library_feed`; whether each book's feed and the library's (`library_token`) have a token now, `has_token`, and which, `token_id`, an id of its own that opens nothing; never the token; and `reach`, from where the feeds open: `private_network`, `this_machine` (no `privateAddress` set) or `nowhere` (a public one) |
| `audiobook-feed::books::add` | `{ asin, account?, marketplace?, wait_seconds? }`; `marketplace` is the book's own, from its library item, kept with the book. Without them, a book that was taken out or failed is copied for the account and marketplace it had; any other for the `account` setting, in the marketplace saved with it, else us | The book's record, with the account it was copied for (`account_id`, Connect's id, which a rename keeps, and `account`, its name) and its marketplace. A ready book is answered as it is only for the same `account_id` and marketplace, asked of Connect (`connect::accounts::get`); for another account or marketplace, or a record without an account (an imported book, or one copied before accounts were kept), the book is copied. A copy still under way for another account or marketplace is left to it, and the call fails with `CopyFailed`. Fails with `CopyFailed` and the feed's own sentence for why. A book that was taken out comes back as it was: an imported one unless `account` is named, a copied one unless another account or marketplace is. While another copy is tried, or after it failed, the record has the one before as `kept`. After a failure `add` without an account puts that back; while the copy is under way, take the book out and add it again. The record says `copying` before Audible is asked, and a copy that ends is saved only while the record still waits for it: a book put back or imported meanwhile stays |
| `audiobook-feed::books::remove` | `{ asin }` | The record, now `skipped`, with the book as the feeds had it: the sync never copies it again, and a copy still under way ends without putting it back. Its files stay in storage, and while they are there `add` puts the book in again as it was, an imported one too, until another copy or import replaces it |
| `audiobook-feed::books::import` | `{ asin, title, files: [{ bucket, key, title?, duration_ms? }], authors?, narrators?, summary?, cover?, chapters?, added_at? }`; `added_at` is when the book joined the feeds it comes from, so it keeps its dates and its place in the library feed. Unless given, a book that was in these feeds before keeps the date it had; any other is of now | The record, `ready`, with `before`, the book the feeds had earlier under this ASIN, taken out or kept beside a copy that failed, when this one replaces it. Fails with `MissingFile` for a file storage does not have, `StorageSilent` when storage did not say whether it has it, `WrongFile` for one that is neither audio, `video/mp4` nor a file stored without a type whose name ends as audio does (the cover: not an image), `OtherBucket` for a bucket the `importBuckets` setting does not name, and `AlreadyInFeed` for a book in the feeds or being copied |
| `audiobook-feed::sync` | `{}` | `started`: books whose copy was started or looked at; `already`, `skipped`. A copy under way or failed is looked at again only for the account it was started for, while its name still stands for the same account in Connect, never as the default; with `copy: all`, the sync account is resolved to its `account_id` once, and a book counts as copied only when its record is for that id and the book's marketplace. The feeds keep one record per book: a copy for another account or marketplace replaces a ready one when it starts, and the book is out of the feeds until that copy is ready. A copy left unfinished when its account was renamed is not looked at again by the sync, which finds accounts by name: add the book under the new name, and audible picks up its own copy, which is kept by `account_id` |
| `audiobook-feed::feeds::mint` | `{ asin?, replace? }` | A token for the library feed, or one book's: `feed`, `address`, `token`, `token_id`, `with_token`, shown this once. Fails with `FeedHasToken`, changing nothing, when the feed has a token and `replace` is not true; of several calls at once for a feed without one, one mints. With `replace`, the token before it ends. Denied to agents, and not observable, since an observer is handed the answer |
| `audiobook-feed::feeds::revoke` | `{ asin? }` | `{ feed, revoked }`: that feed opens for nobody until a new token is minted |
| `audiobook-feed::on-new-book` | an observation of `audible::on-purchase` | Starts the copy of a new book when `copy` is not `none`; it is how `copy: new` works. The buyer is resolved to Connect's `account_id`: a book already ready or under way for that id and marketplace is left as it is, and so is another account's copy under way. Not private, because the engine delivers no observation to a private function. It acts only on an activation of the feed's own observer, whose id the worker makes at start and the engine gives to no other connection: a direct call (an agent's included) copies nothing. `iii-permissions.yaml` denies it too |

### The routes

A feed asks for its token and a file for its own file token or its feed's (`401` without), a request addressed to a public name is turned away (`403`), and nothing is served while a public address is set (`503`).

| Route | Serves |
| --- | --- |
| `GET /audiobooks/feed` | Every ready book, newest first |
| `GET /audiobooks/books/:asin/feed` | One book |
| `GET /audiobooks/books/:asin/audio/:part` | A part's audio, streamed from storage with `Range` passed on, so apps seek |
| `GET /audiobooks/books/:asin/cover` | The cover |
| `GET /audiobooks/books/:asin/chapters` | The chapters, as Podcasting 2.0 JSON |

A book copied from Audible is one episode, its chapters inside the M4B (which Apple Podcasts and most apps show) and in the chapters route. A book imported in parts is one episode per part, numbered, GUIDs `<asin>-000`, `<asin>-001`.

## Moving books from another server

Books already converted elsewhere come in without downloading or converting again: copy the files into a storage bucket the `importBuckets` setting names, then call `audiobook-feed::books::import` per book with its files in order, and the date it had there as `added_at`. Copy the audio and the cover only; the encrypted originals are not needed. The routes change, so each podcast app subscribes again to the new address.

## Permissions

Listing is open to agents, and no answer holds a token. Adding and syncing copy books the person owns: an agent's call waits for the person's yes, while the schedule's sync and the copy of a new purchase run on the person's own `copy` setting. Taking a book out and importing one are open to agents too: a book taken out can be put in again as it was, and an import takes only a book that is not there yet, from buckets the person named. Every write refuses a field it does not take, by its name, so a misspelt `asin` never means the library's feed. Minting and revoking a token are denied to agents: a minted one opens the person's books, and one that is replaced or revoked ends for every app that uses it ([iii-permissions.yaml](https://github.com/JustYannicc/iii-workers/blob/main/workers/audiobook-feed/iii-permissions.yaml)). The worker keeps inputs and outputs out of the engine's traces.

## Observability

Each function call and each route request is one wide event, with the ASIN and the copy's state (`copy.asin`, `copy.status`), or the route and its status.

A copy that fails, the audible worker not answering included, is recorded on its book as `failed` with its `reason`, and a sync an hour later tries it again. The `reason` is the feed's own sentence for the kind of failure (`src/copy-said.ts`), with the audible worker's licence-refusal codes or a refusal's HTTP status where there is one, never the failure's text: a failure can carry Audible's words or an address, and a book's record outlives the call. What repeats (the five-minute check, the copies each sync starts, the copy a new book starts) says a failure as a warning on its wide event once, when it first happens or its reason changes, and once more when it works again; never the same failure on every repeat, and never nothing.

## Files

| File | For |
| --- | --- |
| `src/contracts.ts` | The functions' contracts (`audiobook-feed/contracts`) |
| `src/books.ts`, `src/copy.ts`, `src/copy-said.ts` | The functions; a copy through `audible::book::download`; the sentence a failed copy leaves on its book |
| `src/routes.ts`, `src/rss.ts` | The http routes; the feed's XML and chapters |
| `src/access.ts`, `src/reach.ts` | Feed and file tokens, how a request presents one, and which addresses are private; from where the feeds open |
| `src/store.ts`, `src/kept.ts`, `src/storage.ts` | The books' records and the tokens' hashes in `state`; the storage worker's functions |
| `ui/` | The console page: its state and calls as atoms (`src/state.ts`), the clipboard, the rows and questions |
| `tests/` | The functions against stand-ins of `audible` and `storage`; the feed's XML; minting and revoking tokens, and the routes refusing without them or at a public address, through Effect's web handler; the page's state over an in-memory console, and its rows drawn in a DOM |
