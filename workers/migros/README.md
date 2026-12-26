# migros

Migros's online shop (migros.ch) as functions on the engine, so an agent can do the grocery shopping a person does in the shop's own app. It covers the catalogue and offers, favourites, shopping lists and past orders (so "the usual" is one call), the cart with substitution rules, delivery and pickup slots, checkout behind a person's approval, orders and changes to them, Cumulus points, coupons, vouchers and receipts, and events for an order's state, a slot opening and a product in the cart that cannot be bought online any more. Migros has no API for its customers, so the worker makes the calls the shop's own web app makes, through a signed-in browser session the `web-sessions` worker holds for the account. It never sees a password, a cookie or a payment detail. **For now it reads and does not write:** every function that would change something in the shop (the cart, coupons, placing, changing or cancelling an order) refuses with `NotOffered`, because nobody has yet seen the real shop answer the request it sends ([Confirming a route](#confirming-a-route)). **At the real shop, searching products, reading one and the offers work, without an account.** The sign-in has not been tried with a real account yet, and nothing has been read as a customer: the lists, the cart and Cumulus are read in the shapes the shop's own scripts read; favourites, orders, addresses, slots, checkout and a single receipt's lines, whose addresses this worker only guessed, fail there with `NeedsAnotherRoute` ([Routes and what is confirmed](#routes-and-what-is-confirmed)).

## Install

```sh
iii call compose::add worker=migros worker=web-sessions worker=connect
```

Spending money (placing, editing or moving an order) also needs iii's [`approval-gate`](https://github.com/iii-hq/workers/tree/main/approval-gate) on the engine, in a version that keeps a receipt for a person's allow (`approval::receipt::consume`, [below](#what-spends-money)), with each spending function in its `always_ask`. Without it every spending call is refused.

The worker registers its site with `web-sessions` when it starts, and its `web_session` service `migros` with Connect, and makes every call through `web-sessions`. The person connects the Migros account on Connect's page, or with `web-sessions::accounts::sign-in {site: "migros", account}`, and finishes signing in in iii's Browser app. Only the catalogue (search, a product's details, the offers) is known to work, and it needs no account. **Not checked against the real shop yet:** everything but the catalogue. Several of those calls are guesses ([Routes and what is confirmed](#routes-and-what-is-confirmed)). Everything is proven against a stand-in shop ([below](#prove-it-against-the-stand-in-shop)).

## Quickstart

```sh
iii call migros::product::search query="oat drink"
# { "products": [ { "id": "100000001", "name": "Oat drink", "price": 195, "size": "1 l", "available": true, … } ] }

iii call migros::cart::view
# { "name": "Basket", "lines": [ … ], "total": 1540, "unavailable": [], "others": 0 }

iii call migros::checkout::prepare slot=d-20990602-14
# { "quote": "…", "lines": [ … ], "slot": { … }, "address": { … }, "payment": "twint", "fees": 990, "total": 2530, "expires": "…" }
```

The answers above are the stand-in's; at the real shop the search and the offers work, the cart has not been tried, and the checkout fails for now. Money is in centimes: `2530` is CHF 25.30. Once its route is confirmed, an agent calls `migros::checkout::place` with that quote, unchanged, and a person approves it; until then it refuses with `NotOffered`.

## Configuration

Entry `default-migros` in the default Compose namespace (`migros` when started directly). Change it with `configuration::set`; the next call uses the new value, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `paceMillis` | `2000` | Least time between two requests to the shop for one account (at least 500): never faster than a person clicking. `web-sessions` keeps its own floor of 2 s on top |
| `searchLimit` | `20` | How many products a search, the offers or the favourites return when the caller does not say |
| `quoteMinutes` | `10` | How long a quote from `migros::checkout::prepare`, `migros::order::preview-edit` or `migros::order::preview-reslot` can be used |
| `watch` | `true` | Whether `migros::watch::check` looks for changes, slot watches included |
| `watchMinutes` | `15` | Least time between two looks (15 to 1440). The schedule runs every 15 minutes, so 20 looks every 30 |
| `watchAccounts` | `[]` | Which accounts the watch looks at, by name; the default account when empty. An account with a slot watch is always looked at too, its orders and cart included |

## What spends money

Four functions change what is charged: `migros::checkout::place`, `migros::order::edit`, `migros::order::reslot` (a slot's fee can differ) and `migros::order::cancel`, which gives up the booked slot and has the shop refund the order. Cancelling takes the order's total among its arguments, so the person approves the amount, and refuses with `Changed` when the total is no longer that; it needs no quote. All four take the account by name, never the default, and the currency (`CHF`) as their preview gave it, so the person approves which account pays and in what. The other three each take a quote that its own preview offered (`migros::checkout::prepare`, `migros::order::preview-edit`, `migros::order::preview-reslot`) as its whole input: for a placing, the lines, the slot, the address, the kind of the saved payment method, the fees and the total. So the approval a person sees in iii's `approval-gate` shows exactly what will happen. **For now all four refuse with `NotOffered`** before asking anyone: what they send has not been seen answered by the real shop ([Confirming a route](#confirming-a-route)). Each keeps its code (`<name>OnceConfirmed` in `src/checkout.ts` and `src/orders.ts`), run by the tests and the proof on an engine against the stand-in exactly as it will be served; once its route is confirmed it:

1. refuses with `NeedsPersonApproval` (from the [`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval) package, whose `reason` says which case) unless a person allowed exactly this call: the gate keeps a receipt for a person's allow of the arguments it held, in its own memory, and the call spends it, once. A call still waiting for the person does not count, and neither does one an allow rule, an "approve always" grant or a session in full mode let through, or another worker calling directly;
2. refuses with `QuoteGone` a quote it did not offer to this function and account (or that was changed in the state worker since: each quote is signed with a key that lives only in this worker's memory, so a restart forgets older quotes too), one already used, or one past `quoteMinutes`. A quote is used up with a compare-and-set before anything is sent, so two calls cannot both use it;
3. refuses with `Changed` (saying which) a quote whose fields were edited after it was offered, and, after pricing again, any difference: for a placing in the lines, slot, address, payment method or total; for an edit in the total; for a move in the slot, its fee or the total;
4. sends the shop only the request the person approved (`src/migros/approved.ts`): built with `web-sessions`' `approvedJson` from the approval and the call's own arguments, with the total and currency, and the slot, address or changed products, bound to what the person approved. A body holding anything else there is refused before anything is sent, and `web-sessions` sends only the request the approval was built for. The total goes to the shop too, so it refuses if its own price moved in between;
5. answers `NeedsPerson` (`payment_confirmation`) when the shop wants a payment confirmed in the bank's or TWINT's app, rather than waiting.

**Placing an order waits on the gate.** Stock `approval-gate` keeps no receipts yet, so with it every call that spends is refused (`gate_without_receipts`), and stays refused until the gate with receipts is in (`docs/upstream.md`, "`approval-gate`: a receipt for a person's allow, spent once"). The check is not weakened to make the worker usable sooner. What a worker on the engine can still do is the `person-approval` README's: make a spend refuse, never make one go through. Keep the engine's port private all the same.

No function accepts or returns payment details. The shop's saved method is used, and only its kind (`card`, `twint`, `invoice`, `postfinance`, `other`) is read from the shop's answer. A placing's quote also keeps a fingerprint of the method (a hash of its kind and the shop's id for it), so a switch from one saved card to another refuses with `Changed` too; the fingerprint never leaves the worker.

## How it reaches the shop

Migros has no customer API, and its site answers 403 to every client that is not a browser, signed out too. So `src/route.ts` is one seam with one job: send a request the shop's web app makes, as the account or signed out, and hand back the answer. It goes through `web-sessions`' `json` call (`src/migros/web-sessions.ts`), from a tab signed in as the account, or a visitor's for the catalogue; with `MIGROS_STAND_IN` set, it talks to the stand-in shop instead. `src/migros/site.ts` describes the site to `web-sessions`: its hosts, every call the worker makes and nothing else, the token its pages send for a customer and the one for a visitor (each fetched as the pages fetch it) and how to tell an account is signed in: the account button the shop's header draws for a customer, with a login link in its place for a visitor. The shop asks login.migros.ch whether the person is signed in. That host sets a cookie for itself alone, which cannot be read on the page its root redirects to, so the description names one there that answers in place (`cookie_path`). Which cookie carries a sign-in has not been seen; one with a path other than `/` would still be missed. The customer's token needs a `web-sessions` with contract 5; an older one refuses the description, and once it is replaced this worker has to start again to register. `web-sessions`' failures become this worker's own: `NeedsPerson` (same reasons), `TooFast` as `RateLimited`, a call or page the description does not cover as `UnexpectedAnswer`, the site down as `ShopRefused`, and `web-sessions` not running as `NeedsAnotherRoute`. The route goes at a person's pace: one request per account at a time, at least `paceMillis` apart. It never retries a `429`; it passes it on as `RateLimited`. A spend does not take the route: it goes straight through `approvedJson` and `json` (`src/migros/approved.ts`), so `check:worker` can see that every spend's write is bound to the person's approval, and is paced by `web-sessions`' own floor.

### Routes and what is confirmed

`src/migros/routes.ts` lists every call the worker makes. Where a route's shape comes from says how likely it is to be right; **confirmed** means its request, as this worker sends it, has been seen answered by the real shop, in the shape `src/migros/wire.ts` decodes. A read on an unconfirmed route runs when its address comes from the shop's own scripts: a wrong shape fails with `UnexpectedAnswer` and changes nothing. A read at a guessed address is never sent to the real shop and fails with `NeedsAnotherRoute`: one 401 from an address the shop does not have would mark the account as signed out, and the reads that work would stop with it. The watch goes on without those parts, so at the real shop `migros::on-order-changed` and `migros::on-slot-opened` are never raised for now. A write on an unconfirmed route refuses with `NotOffered` and sends nothing.

The search, the product cards and a product's details were confirmed on 22 December 2026, signed out, through `web-sessions` on a scratch engine: a search with hits, one with promotions, one with none, a product with its ingredients, and an id the shop does not know. The offers were confirmed on 26 December 2026 the same way: the list, and those on offer among what a search finds. What they showed:

- **Prices and offers are the online shop's for a visitor** (warehouse 2, the one its pages use before an address is given). They can differ for an address, and in a store.
- **Names, ingredients and allergens are in German**, and allergens come as the shop's own sentence. A product without `allergens` is one the shop names none for, not one that has none. Among the ingredients, what the shop sets in bold as an allergen comes in capitals.
- **A product's id is the shop's `uid`**, since what is sold only online has no Migros article number.
- **An offer is a badge of a promotion type or a promotion price.** A partner's badge is none, and a type not seen before is noted on the wide event. The cards say no end date. The shop's list of offers takes no word, so offers with one are what is on offer among the first 100 products its search finds. A product of that list whose card says neither is returned without `offer`. On an offer the unit price is already the offer's.
- **`available` says that the online shop sells it**, not that it is in stock. The cart's `unavailable` and `migros::on-cart-unavailable` rest on it, and nobody has seen yet what the shop says of a sold-out product: they mean that a product cannot be bought online at that look, for a day or for good.

As the account, every call also needs the bearer token the pages send, in place of the visitor's. The shop's script keeps it in the page's memory only and gets it in three steps: `GET /authentication/public/v1/api/oauth/authorize` answers an address on login.migros.ch, a hidden frame opens that address and is sent back with a code, and `GET …/oauth/login-success` trades the code for the token. `web-sessions` takes the same steps (`code_from`). A visitor's try at the real shop on 26 December 2026 came back with `login_required`, as it should; the trade itself needs a customer.

What the shop's own scripts, read that day, say of a customer's answers:

- **The shop marks no list as the cart.** Its pages open the newest list, unless the person picked another on that device, which no other device can see. So the cart here is the newest list, and its answer names it.
- **A list holds ids, not products.** The products come from their cards, at a visitor's prices. What is no longer sold is under `unavailable`, and entries that are no single product (words the person typed, ingredients, a promotion over several products) are counted in `others`.
- **A product in a list is named by the same `uid` as in a search.**
- **An answer in another shape than expected names the fields that do not fit**, never what they hold, so the first real try says what to correct.

| Area | Route | Its shape comes from | Confirmed |
| --- | --- | --- | --- |
| Search, a product (reads) | `POST /product-display/public/v2/products/search`, `POST …/v4/product-cards`, `GET …/v2/product-detail` | the shop's own answers to a visitor | 22 December 2026 |
| Offers (a read) | `POST /product-display/public/web/v3/products/promotion/search`, then the product cards | the shop's own JavaScript and its answer to a visitor | 26 December 2026 |
| Lists and cart (reads) | `GET /shopping-list/public/v1/lists/overview`, `GET …/v2/list/details`, then the product cards | the shop's own JavaScript, 26 December 2026 | no |
| Cart (writes) | `PUT /shopping-list/public/v3/items` | the same; the note and the substitution are guesses | no |
| Favourites | `GET /product-display/public/v1/my-products` | a guess | no |
| Addresses, slots | `GET /customer/public/v1/addresses`, `GET /delivery/public/v1/timeslots` | a guess | no |
| Checkout | `POST /checkout/public/v1/summary` (a read), `POST /checkout/public/v1/orders` (a spend) | a guess, the spend's body too | no |
| Orders | `GET /order/public/v1/orders[/{id}]`, `POST …/{id}/items/preview` (reads); `POST …/{id}/cancel`, `PUT …/{id}/timeslot`, `PUT …/{id}/items` (spends) | a guess, the spends' bodies too | no |
| Cumulus | `GET /retentionapi/public/web/v1/cumulus-profile`, `cumulus-coupons`, `cumulus-bons`, `receipts` (reads); `POST …/cumulus-coupons/{ean}/activate` and `deactivate` (writes) | the shop's own JavaScript, 26 December 2026; a receipt's date, store and id are a guess | no |
| A receipt's lines | `GET account.migros.ch/ma/api/user/receipt/{id}/product` | path from the same; shape a guess | no |

The four spends' bodies carry the total the person approved as `expectedTotal: { amount: "<centimes>", currency: "CHF" }`, beside the slot, address or items, which is how `web-sessions` binds them to the approval. If the shop's own calls do not take the total in their body, those writes cannot go as json writes and move to a page run with `web-sessions`' `approvedWrite`, which reads the total off the page instead.

### Confirming a route

Confirming needs the owner's own signed-in session on the real shop, so it happens with them, once `web-sessions`, `browser`, `connect` and this worker run on their engine, never on a scratch engine and never by an agent alone. Nothing of the person's (an address, an order, a token, a total) goes into this repository: only route shapes, field names and how amounts are written.

1. **Sign in.** The person connects the Migros account on Connect's page and finishes signing in in iii's Browser app. Meanwhile, with the developer tools open, note the login page's form (its address, and the selectors of the username and password fields and the submit button): that is the site's `sign_in` description (`src/migros/site.ts`), not known yet, so for now a person always signs in by hand. With it, `web-sessions` can sign in again from the vault.
2. **Paths.** Run `web-sessions::discover {site: "migros", account}`; in the tab it opens, the person uses the shop as an agent would (search, open the cart and a shopping list, add a product and change it, pick a substitute, load and take off a coupon, go to checkout and pick a slot, open past orders and a receipt) without buying anything, then presses Continue. `web-sessions::discoveries::get {site: "migros"}` lists what the pages called: method, host, path pattern and status, never a body, header or query. Correct `src/migros/routes.ts` and the endpoints in `src/migros/site.ts` to match, and the stand-in (`stand-in/`) with them.
3. **Reads.** Call `migros::list::list`, `migros::cart::view` and the Cumulus reads as the account. One that answers is confirmed. One that fails with `UnexpectedAnswer` names the fields that do not fit: correct `src/migros/wire.ts` or `src/cumulus.ts` and the stand-in.
4. **Write bodies.** The cart names a product by the `uid` a search gives. Check which number the orders and a substitute take. Discovery keeps no body, so each write's body is read the same way: with the Network panel open, the person does the write once in the shop's own pages (add to the cart, set a substitute, load a coupon; for a spend, only what they meant to do anyway, such as placing an order they wanted) and reads the request's payload: its field names, and how a total and its currency are written. Compare it with the body the function builds (`approvedRequest` in `src/migros/approved.ts`; `tests/approved.test.ts` shows each), and change the body, `src/migros/wire.ts` and the stand-in to match.
5. **Serve it.** For each write whose request now matches what the shop's pages send: drop `refuses` and `unconfirmed(…)` from its contract, move its line from `tests/unconfirmed.ts` into `src/functions.ts` in place of its refusal (a spend with its `requirePersonApproval` or quote `spend`), mark its route confirmed in the table above, and land the change with its tests passing.
6. **First call.** The first real call of a write the person watches: a cart write, then the cart read back in the shop's own pages. A spend's first real call is one the person approves in `approval-gate`, at an amount they meant to spend.

## What a person can do in the shop, and the function for it

Migros has no customer API, so nothing goes through one. Of the worker's 41 functions, 38 reach the shop through another route, the shop's own web app signed in as the account (35 functions to call and 3 events), and 3 refuse because no route will do them for an agent; each says why and where the person does it. Every row below is built and proven against the stand-in. The twelve writes marked † refuse with `NotOffered` until their route is confirmed ([Confirming a route](#confirming-a-route)); their code is there and tested.

| What a person does in the shop | Function | Through an API | Another route | Not possible |
| --- | --- | :-: | :-: | :-: |
| Search products; read one with ingredients, allergens and origin | `migros::product::search`, `migros::product::view` |  | ✔ |  |
| See what is on offer online | `migros::offer::list` |  | ✔ |  |
| See favourites and products bought often | `migros::favourite::list` |  | ✔ |  |
| See shopping lists; read one | `migros::list::list`, `migros::list::view` |  | ✔ |  |
| Put a whole list in the cart † | `migros::list::to-cart` |  | ✔ |  |
| Put a past order in the cart † | `migros::order::reorder` |  | ✔ |  |
| See the cart and what cannot be delivered now | `migros::cart::view` |  | ✔ |  |
| Add, set or remove a product in the cart † | `migros::cart::add`, `migros::cart::set`, `migros::cart::remove` |  | ✔ |  |
| Choose a substitute for a product missing on the day † | `migros::cart::substitute` |  | ✔ |  |
| See delivery addresses | `migros::address::list` |  | ✔ |  |
| See delivery or pickup slots with fees | `migros::slot::list` |  | ✔ |  |
| Check out and pay † | `migros::checkout::prepare`, `migros::checkout::place` |  | ✔ |  |
| See orders and their state; read one | `migros::order::list`, `migros::order::view` |  | ✔ |  |
| Cancel an order † | `migros::order::cancel` |  | ✔ |  |
| Move an order to another slot † | `migros::order::preview-reslot`, `migros::order::reslot` |  | ✔ |  |
| Change an order's products † | `migros::order::preview-edit`, `migros::order::edit` |  | ✔ |  |
| See the Cumulus card and points | `migros::cumulus::view` |  | ✔ |  |
| See coupons; load one onto the card or take it off † | `migros::cumulus::coupons`, `migros::cumulus::activate`, `migros::cumulus::deactivate` |  | ✔ |  |
| See vouchers | `migros::cumulus::vouchers` |  | ✔ |  |
| See receipts; read one's lines | `migros::cumulus::receipts`, `migros::cumulus::receipt` |  | ✔ |  |
| Be told when a slot opens | `migros::slot::watch`, `migros::slot::unwatch`, `migros::watch::list`, event `migros::on-slot-opened` |  | ✔ |  |
| Be told when an order moves on | event `migros::on-order-changed` |  | ✔ |  |
| Be told when a product in the cart cannot be bought online any more | event `migros::on-cart-unavailable` |  | ✔ |  |
| Look for all of these now | `migros::watch::check` |  | ✔ |  |
| Redeem a voucher | `migros::cumulus::redeem` |  |  | ✔ |
| Add or change a payment method | `migros::account::payment` |  |  | ✔ |
| Sign in, change the password or second factor | `migros::account::sign-in` |  |  | ✔ |

An event whose raise failed is raised again at every look while it still holds. A raise that failed by timing out may have arrived all the same, so an event can come more than once: compare the order and its state, the watch and the slot, or the products.

## Prove it against the stand-in shop

`stand-in/` is a small shop written for proofs. It answers every route above over invented goods and one invented account, and it can be told to change things (a price, stock, a slot filling up, an order moving on, a second factor, a payment to confirm). The tests run every function against it over HTTP, the writes as they will be served once confirmed (`tests/unconfirmed.ts`) and as they are served now (`tests/refusals.test.ts`: each refuses, sends nothing and asks nobody), and the four spends also on `web-sessions`' own functions with the stand-in behind the site's pages (`tests/approved.test.ts`): once with the person's allow, nothing without it, and nothing when the body holds a total or a fact the person did not approve. To run the worker against it on an engine:

```sh
node stand-in/serve.ts 4710 &
MIGROS_STAND_IN=http://127.0.0.1:4710 pnpm dev
pnpm call migros::product::search '{"query":"milk"}'
curl -X POST localhost:4710/control -d '{"do":"setOrderStatus","args":["ord-1","IN_DELIVERY"]}'
```

`MIGROS_STAND_IN` is read once at start and is never a setting, so a running worker cannot be pointed at another shop. It points reads straight at the stand-in, without `web-sessions`; the writes refuse in the worker as served, so nothing is written this way.

## Prove it on an engine

`live/` proves a spend end to end on a scratch engine, through the same workers as on the owner's engine: Connect, `web-sessions` and iii's `browser`, with a stand-in of the website (`live/website.ts`: a sign-in form, a page, and the shop's JSON answered by the stand-in shop). With `MIGROS_WEB_URL` set, the worker describes its site at that address, with the stand-in's sign-in form. The worker it runs is `live/worker.ts`: everything `src/index.ts` runs, with the writes as they will be served once confirmed (`tests/unconfirmed.ts`), since the shipped worker refuses them. `live/gate.ts` stands in for an `approval-gate` that keeps receipts.

```sh
III_BIN=<an iii 0.27.1 binary> pnpm engine --with browser   # then: pnpm engine --with cron
node live/website.ts 4720 &
(cd ../connect && node --import ../../scripts/engine-check.ts --env-file=../../.env src/index.ts &)
(cd ../web-sessions && WEB_SESSIONS_ALLOW_LOOPBACK=1 WEB_SESSIONS_MANAGERS=connect,migros-proof \
  node --import ../../scripts/engine-check.ts --env-file=../../.env src/index.ts &)
MIGROS_WEB_URL=http://127.0.0.1:4720 node --import ../../scripts/engine-check.ts \
  --env-file=../../.env live/worker.ts > migros.log 2>&1 &
MIGROS_WEB_URL=http://127.0.0.1:4720 MIGROS_WORKER_LOG=migros.log III_HTTP_URL=<the engine's http> \
  node --import ../../scripts/engine-check.ts --env-file=../../.env live/prove.ts
```

It adds the account on Connect's page and signs it in from the vault, reads the cart, prepares a checkout, then places it as the agent harness:

- with no gate on the engine: `NeedsPersonApproval` (`no_gate`), nothing sent;
- with a gate but no allow: `NeedsPersonApproval` (`not_allowed`), nothing sent;
- with the person's allow but a price that moved after the quote: `Changed`, nothing sent;
- with the person's allow for exactly the new quote: the order is sent once, its body carrying the approved total, and the same call again is `NeedsPersonApproval` (`allow_used`).

Last, it checks that the worker's log holds no session cookie or password.

## Permissions

`iii-permissions.yaml` lets an agent read and prepare a quote without asking, and leaves every write out, so it needs approval. It denies the settings hook to agents. The three events are private: only the worker raises them, and a chat may observe them. The refusing functions are allowed: they change nothing.

## Observability

Each invocation is one wide event with what the function is about (`cart`, `order`, `checkout`, `catalogue`, `cumulus`, `watch`) and, for each request, the route's shape (ids as `:id`), whether it was signed in and the status. Bodies never go on it. The worker sets `III_DISABLE_TRACE_PAYLOADS`, so the engine's traces do not copy a person's orders, addresses or receipts.
