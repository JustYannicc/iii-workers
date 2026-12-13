# web-sessions

Acts as a person on a website that has no API for their account. Lots of things a person does on the web have no API: a shop's cart and checkout, a streaming site's watch list, an audiobook store's wishlist, a railway's customer account, direct messages. A service worker for such a site describes it once. It then asks this worker to run steps on the site's own pages as an account, or to call one of the JSON endpoints the site's own pages call, and gets typed results back. It is never given a session, a cookie or a password, and neither is the agent that calls it.

It sits on top of iii's stock [`browser`](https://github.com/iii-hq/workers/tree/main/browser) worker and is not a second browser. Each run opens a private (incognito) tab with its own cookie jar, loads the account's saved session into it, runs the steps, saves the session the tab ends with, and closes the tab. What [`connect::request`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect) does for an API, this does for a website. It trusts the workers on its engine and nothing else: read [Whom it trusts](#whom-it-trusts) before relying on it.

## Install

```sh
iii call compose::add worker=web-sessions
iii call compose::add worker=browser
iii call compose::add worker=connect
```

It needs iii's `browser`, `state`, `secrets`, `configuration` and `cron` workers on the engine, and [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect), which keeps each account's session. A site's service worker registers its `web_session` service with Connect as well as its site here.

## Quickstart

A service worker describes its site and registers it when it starts:

```ts
import { defineSite } from "web-sessions/site";

export const shop = defineSite({
  id: "shop",
  name: "Shop",
  origins: ["https://shop.example.com"],
  pages: ["/cart", "/orders/*"],
  endpoints: [{ method: "GET", path: "/api/cart" }],
  signed_in: { path: "/account", css: "[data-user]" },
  sign_in: {
    path: "/login",
    username: "#email",
    password: "#password",
    submit: "button[type=submit]",
  },
});
// Serve shop.registered beside the worker's functions.
```

A person signs an account in once, on Connect's page: its Connect button calls `web-sessions::accounts::sign-in { site, account }` as `connect`, an account manager, and a private tab waits in iii's Browser app (`{ "state": "signing_in", "tab": "…", "how": "Open iii's Browser app: …" }`). A call from the command line names no worker or another one, and is refused: only the site's own worker and Connect sign its accounts in.

From then on the service worker reads as that account:

```ts
const { results } =
  yield *
  shop.run({
    account: "personal",
    intent: "read",
    steps: [
      { do: "go", path: "/cart" },
      {
        do: "read",
        as: "items",
        each: ".cart-item",
        fields: { name: { css: ".name" }, price: { css: ".price" } },
      },
    ],
  });
const cart =
  yield * shop.json({ account: "personal", method: "GET", path: "/api/cart" });
```

## Configuration

Entry `web-sessions` in iii's configuration worker, changed with `configuration::set` while the worker runs. What only whoever runs the engine decides is in the worker's environment, which no worker can write: `WEB_SESSIONS_MANAGERS` (the account managers, `connect` by default), `WEB_SESSIONS_SITE_OWNERS` (site ids pinned to a worker of another name, JSON by site id) and `WEB_SESSIONS_ALLOW_LOOPBACK=1` (a stand-in site on this machine, for tests and proofs).

| Setting | Default | What it does |
| --- | --- | --- |
| `pace_ms` | `2000` | The least time between two page loads or JSON calls for one account. A site may ask for more, never less, and nothing goes below one second, whatever is set |
| `most_download_megabytes` | `10` | The largest file `web-sessions::download` hands on; every answer travels through the engine as one message |
| `most_wait_ms` | `30000` | How long a call waits for its turn before failing with `TooFast` |
| `max_steps` | `60` | The most steps one run may take |
| `keep_alive_hours` | `12` | How often each connected account is opened to check it and save its renewed session |
| `sign_in_minutes` | `15` | How long a person has to finish signing in in the browser tab |
| `routes` | `{}` | Where an account's browser runs, by `site/account`: `{ "runs_on": "engine" \| "device" \| "hosted", "egress"?: "<route>" }`. Only `engine` without an egress route is available today; the others fail with `RouteUnavailable` (see [What it cannot do yet](#what-it-cannot-do-yet)). A call that must leave by one route passes `require_egress: "<route>"` on `run`, `json` or `download`, and is refused with `RouteUnavailable` before anything is sent unless the account is set to exactly `{ "runs_on": "engine", "egress": "<route>" }` |

## Whom it trusts

- **Workers on the engine are trusted.** web-sessions cannot protect a session or a vault login from another worker on the same engine. Stock `secrets::set` takes no caller, so any worker can rewrite any secret's value. Any worker can also add itself as a secret's consumer and so read it, and any worker can write `state`. What `secrets` gives here is encryption at rest, values nobody reads until a worker adds itself as a consumer, and an `on-changed` on every write. It gives no write protection. A `secrets` worker that checks who may change a secret would close this.
- **Agents are not trusted** and never reach web-sessions: agent-guard denies `web-sessions::*`, and every function checks that its caller is the worker that registered the site.
- **Sites and their pages are not trusted.** What a page or an answer carries is withheld by pattern (below); a step runs only on the site's own pages.
- **Addresses are guarded.** Every HTTP call checks each address as it is dialled.
- **Every way to a site asks the account's route first.** A tab, an HTTP call carrying the session, and a file followed off the site are each refused with `RouteUnavailable`, before anything goes out, when the account's `routes` entry is not available. That holds for every function and for the hourly check, and it holds again at the moment of the tab or request, so a route changed during a call still stops it. Guest calls use the pseudo-account `_guest`, whose `routes` key is `<site>/_guest`, so an operator can route a site's guest traffic too.

What follows is built to this. Checks that read the engine's stores (the owner of a site, a login's binding, the hosts a session was signed in on) keep a careless service worker from doing harm. They do not stop a worker that sets out to rewrite those stores.

## Describing a site

| Field | What it says |
| --- | --- |
| `id`, `name` | The site's id (usually the service worker's name) and its name for people |
| `origins` | Where the site lives, https only (`http://127.0.0.1` and `localhost` for a stand-in). Paths go to the first. The session (cookies, localStorage, sessionStorage) is saved for each, so list the site's sign-in provider here too when its cookie keeps the session alive |
| `pages` | The only paths a `go` step may visit. `*` is one segment, a final `**` anything below |
| `endpoints` | The only JSON endpoints a run may call, by method and path, with `origin` for one that lives on another host (an API host). List only what the site's own pages call |
| `apis` | The site's API hosts and what its pages send to them: `auth`, credentials derived from the session at each call (a cookie's value as a header, a token kept in localStorage or sessionStorage, optionally a `field` of its JSON, Google's `sapisidhash`, or a `token` the pages fetch from one of the site's endpoints and keep in memory: an access token from an OAuth refresh, a visitor token from a response header. web-sessions fetches that the same way, through the same transport, keeps it only in its own memory until it runs out (a JWT's `exp`, else `ttl_s`), and fetches it again after a sign-out), and fixed `headers` such as a client name, never a credential. A call to another host carries the site's `Origin` and `Referer`, as a browser's would |
| `signed_in` | How to tell the account is signed in: an element on a page (`{ path, css }`), or an endpoint that answers 2xx (`{ endpoint }`) |
| `sign_in` | The sign-in form (`path`, `username`, `password`, `submit`, `next` for a form that asks for the user first and the password on the next screen, and `code` for a one-time code). It's used to sign in from the vault, and it's the page a person finishes on |
| `trouble` | Elements that mean a person is needed (`captcha`, `second_factor`, `confirm_identity`, and `payment_confirmation` for a payment step), beyond the common ones this worker knows: reCAPTCHA, hCaptcha, Turnstile and one-time-code fields |
| `pace_ms` | A slower pace for this site |
| `require_egress` | An egress route every account of the site must leave by. Each tab, request and file for an account is refused with `RouteUnavailable` before anything is sent, sign-in and the hourly check included, unless the account is set to exactly `{ "runs_on": "engine", "egress": "<route>" }` in `routes`; an account with no entry is refused, never run from the engine's own network. No egress route is available yet (see [What it cannot do yet](#what-it-cannot-do-yet)), so today such a site is refused for every account: it fails closed until the route exists |
| `transport` | `http` (default): `web-sessions::json` sends the session's cookies with no page. `page`: it calls `fetch` inside a signed-in tab, for a site that checks the client |
| `contract` | The web-sessions contract the description is written for (now `2`, which added `require_egress`, `commits`, `MaybeDone`, `total` and `recipient`; `1` is still taken, without `require_egress`). `defineSite` fills it in, and a description for another is refused, so a web-sessions too old for `require_egress` refuses the site instead of ignoring it, and one that names `require_egress` must say `2`. A service worker on the contract-1 kit cannot decode `MaybeDone`: it sees an unknown failure, which it must treat as maybe done |

## Steps

| Step | Does |
| --- | --- |
| `{ do: "go", path }` | Loads a page of the site, at the account's pace |
| `{ do: "click", target, commits?, prepares? }` | Clicks the first visible match as a person's input |
| `{ do: "fill", target, value, commits? }` | Replaces a field's value by typing |
| `{ do: "choose", target, option, commits? }` | Picks an option of a native select by value or label |
| `{ do: "press", key, commits? }` | Enter, Tab, Escape, ArrowDown or ArrowUp |
| `{ do: "wait", target, gone?, timeout_ms? }` | Waits for something to appear, or to go |
| `{ do: "read", as, each?, fields }` | Reads text or attributes into a record, or a list of records with `each`. A hidden or password input always reads `[withheld]` |
| `{ do: "preview", as, each?, fields, total?, recipient?, published? }` | Reads what the person is to approve before a write, as `read` does; a write without an approval stops before its committing step, every preview read. `total: { amount, currency }`, `recipient` and `published: { content, audience? }` name its fields that are what a spend pays, to whom a send goes, and what a send with no one recipient publishes and who can see it (see [Writes](#writes)) |
| `{ do: "expect", css, text, equals? }` | Stops the run with `NotAsAgreed { expected, found }` unless the element says `text` (case and spacing aside): a price the person agreed to, put before the step that commits |
| `{ do: "json", as, method, path, body?, commits? }` | Calls one of the site's endpoints from the page; the result is `{ status, body }` |

`prepares: true` marks an acting step before the commit as one that only builds what the commit acts on and changes only what the person alone sees (see [Writes](#writes)); every acting step before the commit carries it. `commits: true` marks the one step that makes a write happen: the order button, send, book. A write run must mark exactly one, a step that acts, or it is refused before anything is sent. A failure before it has acted (before it, or at it before its click, typing, key or call: a missing target, a turn that did not come, an endpoint refused before it was sent) means nothing was done, and is passed on as it is. A failure once it has acted is `MaybeDone` (see below). Every `preview` comes before the committing step, and the one that names the total or recipient right before it. `MaybeDone` errs safe: `choose` counts as acted before it finds its option, and `fill` at the click that focuses the field, so it can come back when nothing was sent. Read back either way.

A field reads an element's text, an attribute with `attr` (what the page was sent with), or a form control's live state with `prop`: `checked` (a switch or box now), `value` (a field now) or `selected` (an option now). A preview that reads a control's state is the step right before the commit, so a switch turned over before the commit is what is read. When the attribute and the property disagree (a box the page was sent checked, then turned off), the property is what the control is now and what the commit sends; the attribute is only what the page started with. So a fact the person approves about a control (sharing on or off, a quantity typed in) is always read with `prop`, never `attr`. A target is `{ css }` or `{ text }`, where text is what a button, link or label says. Steps are declarative on purpose: none can read cookies or storage, or run a script of its own.

## Functions

| Function | For | Fails with |
| --- | --- | --- |
| `web-sessions::run` | Steps on the site's pages as an account; results under each step's `as` | `NeedsPerson`, `PageChanged`, `NotAsAgreed`, `NotAllowed`, `TooFast`, `SiteUnavailable`, `UnknownSite`, `RouteUnavailable`, `MaybeDone` |
| `web-sessions::json` | One of the site's JSON endpoints as an account, with no page | the same, but `MaybeDone` |
| `web-sessions::download` | A file the site's pages offer (a ticket's PDF, a receipt), as base64 with its content type; up to `most_download_megabytes` | the same as `json` |
| `web-sessions::sites::register` | A service worker declaring its site; the first worker to register an id owns it | `NotAllowed`, `SiteUnavailable` (retried by `registered`) |
| `web-sessions::accounts::sign-in` | Sign an account in: from the vault when a login is given, else by the person in a tab in iii's Browser app | `UnknownSite`, `SiteUnavailable`, `RouteUnavailable`, `TooFast`, `NotAllowed` |
| `web-sessions::accounts::check` | Open the site as the account, let its pages renew the session, save it, and say whether it is signed in; `fresh_until` is when its API token runs out, where the token says. Call it shortly before calls that must not wait for a renewal | the same as `run` |
| `web-sessions::accounts::list` | Accounts of the sites the caller registered (every site for Connect), with their state, never their sessions |  |
| `web-sessions::accounts::forget` | Forget an account's session | `UnknownSite`, `NotAllowed` |
| `web-sessions::discover` | Open the site in a private tab for the person, signed in as an account or as a visitor, and record which JSON endpoints its pages call while they use it | `UnknownSite`, `NeedsPerson`, `RouteUnavailable`, `NotAllowed` |
| `web-sessions::discoveries::get` | What the last discovery saw: method, host, path pattern (ids as `*`), statuses. Never a body, header or query | `UnknownSite`, `NotAllowed` |
| `web-sessions::accounts::on-changed` | Event: an account turned connected or needs_person. Observe it |  |

An hourly job opens each connected account whose last check is older than `keep_alive_hours`, saves its renewed session, signs it in again from the vault where it may, and marks the rest `needs_person`. An account set to a route that is not available (another device, a hosted browser, an egress route) is never opened by it, so the site never sees that account from the engine's own network.

**Failures say what happens next, and nothing is retried in a loop.**

- `NeedsPerson { why, fix, acted? }`: a payment waits for the person's confirmation (`payment_confirmation`: 3-D Secure, an app on their phone; nothing more is done, the account stays connected, and the service worker reads the order's state afterwards), or the account needs its person, because it was never signed in, the site signed it out, asks for a second factor, shows a captcha, wants them to confirm it's them, or signing in from the vault failed. The account is marked, and every later call fails at once, without opening a browser, until the person signs in again. With `acted`, steps of the run had acted (a cart built, a coupon applied) before it stopped: they may have changed something, so read back. A run with an acted step is never renewed and run again on its own.
- `PageChanged { step, expected }`: the page doesn't look the way the steps expect, so the service worker's steps need updating.
- `NotAsAgreed { step, expected, found, acted? }`: an `expect` step found something else (another price), or a `preview` no longer shows what the person approved; nothing after it ran. With `acted`, steps marked `prepares` before it had acted (a cart built): nothing was committed, but read back what they changed. `PageChanged` carries `acted` the same way.
- `MaybeDone { step, committed, cause, needs? }`: the run failed at `step`, for `cause`, after the step marked `commits` had acted, or once every step of a write had run and saving what came after failed. The order, the message, the booking may have happened: read the site back (the order list, the sent folder) before trying again, and tell the person it may be done. Never run it again blind. With `needs` (signed out, a captcha) the account is marked as for `NeedsPerson`, and the tab's session is not saved over the stored one. A payment waiting for the person's confirmation stays `NeedsPerson payment_confirmation`. A call that ended any other way after its step acted (the caller's own timeout, an interrupt, a defect: the caller sees `CallFailed`) is not converted and says nothing either way: unknown, read back before trying again.
- `NotAllowed { code? }`: a call from a worker that does not own the site (see [Who may act on a site](#who-may-act-on-a-site)), a login reference that may not sign this account in, a path, an endpoint or an origin outside the site's description (a path with `..`, an encoded slash or a backslash counts as outside), or a page that left the site's origins after a click; nothing was sent there, and nothing more was done.
- `SiteUnavailable`: the site, or the engine's state or secrets, did not answer usefully. A JSON call that gets something other than JSON (a page, a sign-in form) is this too, and none of what came back is returned. A first line guarding against JSON hijacking (`)]}'`) is read past.
- `TooFast { retry_after_ms }`: going on now would be faster than a person, or the site itself answered 429 (its `Retry-After` is passed on).

A JSON call counts as signed out when the site answers 401, or redirects to its sign-in page or to one of its origins that serves no endpoint (its sign-in provider). Any other redirect comes back as an answer. From a page (`transport: "page"`), calls follow no redirect, so a header the description derives never reaches a host a redirect names, and any redirect counts as signed out: describe a page endpoint at its final address. A download redirected to another host is followed once with nothing of the site's, and only to a public address, checked as the connection is made; from a page the browser hides where a redirect goes, so a site whose downloads redirect off-site needs the default HTTP transport. A token endpoint's 401, its redirect to sign in, or OAuth's 400 `invalid_grant` means signed out; any other refusal is `SiteUnavailable`. A site's own token endpoints are never callable through `json`, `download` or a `json` step: web-sessions calls them itself. When the site turns a JSON call away as signed out, its own pages get one chance first: the account's tab opens the site, which renews what it renews on load (an app signing in silently against its identity provider's cookie, a rolling cookie), and the call runs again. When that fails too and the vault holds the login, it signs in once and the call runs again. Never more than that. A JSON call that is not a GET is sent once: answered as signed out, it fails `NeedsPerson` with `acted: [1]`, since it may have done what it asked, and is never renewed and sent again. Calls that change the same account's session save one at a time, each onto the session stored by then, and a call that ends needing its person saves nothing.

## Registering again

A service worker registers its site on every start, and may change its pages, endpoints and selectors. It may not move a site with signed-in accounts to other hosts: that is refused with `NotAllowed` and `code: "hosts_move_while_signed_in"` (which a service worker can tell the person about) until the accounts are forgotten (the accounts are counted in the site's entry, beside its description), so registering again sends no session, and types no login, anywhere the person did not sign in.

## Signed out

`guest: true` on `run` or `json`, without `account`, acts as a visitor: the public part of a site that refuses non-browser clients. The visitor has a session of its own (its cookies are kept between calls), never needs a person to sign in, and a 401 is an answer rather than a failure. `headers` on `json` adds what the site's pages send that is not the person's credential, such as a visitor's token; a header the site's description derives is refused there.

## Finding the endpoints

Many sites document nothing. `web-sessions::discover` opens the site for the person in iii's Browser app, signed in as the account, with a banner: they use it the way the agent should (without buying or sending anything) and press Continue. `web-sessions::discoveries::get` then lists what the pages called, as method, host and path pattern, ready to copy into `endpoints`. Nothing of a body, a header or a query is kept.

## Writes

A run's effect is read from its steps, never from what the caller says: a step that clicks, presses a key, types, picks an option or calls a non-GET endpoint makes it a write, and the guard is told so. A run with `intent: "read"` that would act is refused before anything is sent. Opening a page, a GET call and a download count as looking, not acting; a site that changes something on a GET (a confirmation link) is written to with that `go` marked `commits: true`, which makes it the write's commit, never run without an approval. A write says what it does, `intent: { write: "Order 3 items for USD 42.10, delivery Friday" }`, marks the one step that makes it happen with `commits: true`, and shows the person every `preview` before that step, or it is refused.

**What each side proves.** web-sessions proves that, in this run, the page showed exactly the facts the write's approval was built from, right before the step that commits it. It does not know whether a person approved anything. That a person approved exactly those facts is `person-approval`'s, in the service worker's handler, and that it happens once rests on person-approval's receipt: the same facts can be replayed as often as a caller likes without it. A spend or send cannot build its write without calling `requirePersonApproval` first: `approvedWrite` takes the proof that call hands back, and nothing else makes one. A json write in a person's name is bound the same way, with `approvedJson` (below). A non-GET `json` from a function marked `nobody_else` (a write that is the person's alone, such as enrolling them in a free class) stays allowed. The digest's function is not exported: an approval is built with `approvedWrite` or not at all.

A service worker writes in one way, with two functions and the same steps and words in both:

- **Its preview function** runs the write's steps with no approval. The steps before the commit run, the ones that build the cart included, every preview is read, and the run stops before the step that commits, with `stopped: "preview"` and what each preview read under its `as`. The service worker shows that to the person.
- **Its spend or send function** asks for the person's approval first, then takes the facts the person approved as its own arguments, never a digest. It calls `kit.approvedWrite(proof, { account, steps, write, shows })` with the proof `requirePersonApproval` handed back, where `shows` is what each preview must read, rebuilt from those arguments, and the steps and words are the preview run's. At each preview the page is read again, and the run goes on only if it shows exactly those facts; otherwise it fails `NotAsAgreed` before the commit.

**Nothing before the commit may spend, send, or hold something another person sees.** The preview run acts before the person has approved anything, so every acting step before the commit is marked `prepares: true` by the site's author, who says with it that the step only builds what the commit acts on (a cart, a form) and changes only what the person alone sees; an acting step before the commit without the mark is refused before anything is sent. A seat reservation, a message, a booking held for a while, anything that spends or that someone else sees, is the commit or comes after it, never before. The steps that build the cart run in both runs, so they must leave the same cart each time (set a quantity, not add one); if they do not, what the preview reads differs from what was approved, and the write is refused. A preview run the person never approves leaves behind what its `prepares` steps did (a cart with the items in it), which is why they may change nothing anyone else sees.

**What the preview does not read is not compared.** So the approval holds the terms that matter, by the contract's own mark: a spend needs exactly one preview that names what the person pays in total (`total: { amount, currency }`, two of its fields), a send one that names to whom it goes (`recipient`), and the approved facts must carry them. A send with no one recipient (a profile's headline, a public post) names what it publishes instead: `published: { content: [fields], audience? }`, the fields holding the text as it will read once committed (read a typed field's `prop: "value"`), and, where the page shows it, the field saying who can see it. Where the page does not show who can see it, the service worker says so in `approvedWrite`'s `audience` ("everyone who sees the profile"), which must be one of the arguments the person approved; it is approved, not read, and a stated audience beside a preview that reads one is refused. That preview is the step right before the commit, with nothing at all between them (no wait, read or call either, since a page's own timer or recalculation could change the price while the run waits), so what was read is what is committed. Every element those fields match, shown or hidden, must read the same, or the run fails `PageChanged`: a hidden leftover with another amount is never what is read. A fee, shipping or a second charge outside the items then changes the total, and the write is refused. A site that shows no total (or no recipient) cannot be written to this way: `approvedWrite` refuses with the reason.

```ts
const steps = [
  goToCheckout, // and whatever builds the cart: they come before the preview that reads what is paid
  {
    do: "preview",
    as: "order",
    fields: {
      title: { css: ".title" },
      quantity: { css: ".qty" },
      to: { css: ".ship-to" },
      amount: { css: ".total .amount" },
      currency: { css: ".total .currency" },
    },
    total: { amount: "amount", currency: "currency" },
  },
  // Right after the preview that names the total: nothing acts or loads in between.
  { do: "click", target: { text: "Buy now" }, commits: true },
];
const words = (o: Order) =>
  `Buy ${o.quantity} × ${o.title} for ${o.currency} ${o.amount}, to ${o.to}`;
// Preview: stops before the click and returns what the page shows, for the person.
const preview = (o: Order) =>
  shop.run({ account, steps, intent: { write: words(o) } });
// Spend: the person's approval first; then only the approved facts, and the page must show exactly them.
const buy = implement(buyContract, (o) =>
  Effect.gen(function* () {
    const proof = yield* requirePersonApproval(buyContract);
    const intent = yield* shop.approvedWrite(proof, {
      account,
      steps,
      write: words(o),
      shows: { order: { ...o } },
    });
    return yield* shop.run({ account, steps, intent });
  })
);
```

`approvedWrite` takes person-approval's proof (`PersonApproved`), which only `requirePersonApproval` makes once the gate's receipt is spent, so a write cannot be built before the approval or without it; a copy of a proof, or one from another process, is refused. It reads the mark from the proof's contract and builds writes for functions marked `spends`, `sends` or `acts_physically`, the ones a person approves call by call; a function marked `sends_to_person` or `nobody_else` gets no approved write from it yet. Every fact `shows` holds must be one of the arguments the person approved, as the proof carries them, or the write is refused: a handler cannot approve one thing and show another.

`approvedWrite` computes each preview's digest from the site, the account, the preview's name, what it shows, every step and the words. An approval for one account, other steps or other words never passes. What `shows` holds must equal what the preview step reads, field for field: each field's text as the page shows it.

**At the commit, before it acts**, the tab must still be on the page the preview right before it read, and that preview, read again, must read the same: a price a page's own script moved, or a tab it moved elsewhere on the site, stops the write with nothing done (`NotAsAgreed`, `PageChanged`). Then the write's approval is spent: `approvedWrite` and `approvedJson` give each write a nonce, and web-sessions records it as used in iii's state right before the commit acts (a json write: right before it is sent). The same approval run again is refused with nothing done; the person is asked again.

### Json writes

A write through one of the site's own endpoints has no page to read, so what is compared is what is sent. The spend or send function asks the person first, then builds the request with `kit.approvedJson(proof, { account, method, path, query?, body?, origin?, binds, terms, audience? })` and sends what it hands back with `kit.json(intent)`:

- `binds` holds, by JSON pointer into the body (`/total/amount`, `/items/0/id`), the facts the person approved, rebuilt from the function's own arguments. Each must be one of those arguments, and the body must hold exactly it there, or the write is refused.
- `terms` names which bound places are the write's terms, as a preview names its fields: `total: { amount, currency }` for a spend, `recipient`, or `published: { content, audience? }` for a send, with `audience` stated when nothing bound says who can see it.
- web-sessions sends only the request the approval was built for: the method, path, query, body and host, for that account. A call carrying an approval that is not this request's digest is refused before anything is sent, and the kit refuses an approval set by hand.

```ts
const place = implement(placeContract, (order) =>
  Effect.gen(function* () {
    const proof = yield* requirePersonApproval(placeContract);
    const intent = yield* shop.approvedJson(proof, {
      account,
      method: "POST",
      path: "/api/orders",
      body: {
        cart: order.cart,
        total: { amount: order.total, currency: order.currency },
      },
      binds: {
        "/total/amount": order.total,
        "/total/currency": order.currency,
      },
      terms: {
        total: { amount: "/total/amount", currency: "/total/currency" },
      },
    });
    return yield* shop.json(intent);
  })
);
```

`pnpm check:worker` holds it: in a worker on web-sessions, the handler of a function marked `spends`, `sends` or `acts_physically`, and every function of the worker's own it reaches (in its file, or through a relative import), makes no json call but a GET written as such, or one given what `approvedJson` built. A call behind a service the handler yields (a `Context`) is not followed.

### The old path

Before writes took person-approval's proof, a write marked no commit: it ran up to its first acting step, and its second run passed the preview's digests back as `intent: { approved, write }`. That path stays, as `intent: { legacy: true, write }` and `{ approved, legacy: true, proof, write }`, only for the services that used it, until each moves to `approvedWrite`:

- linkedin

`pnpm check:worker` holds the list (`LEGACY` in `scripts/web-sessions-legacy.ts`): any other worker that writes `legacy` fails, a listed worker that no longer does must come off it, and the list never takes a worker that was not on it. No new worker starts on the old path. A service reaches `web-sessions::run` only through its kit's `run`, never `call(run, …)` itself, so the kit sees every intent.

On the old path a run stops before its first acting step unless it carries `approved`, the run's preview comes before that step, and the answer carries `previews`, the digests, which anyone can recompute from the steps and words. So the digests prove nothing about a person: each listed service asks the person in its own handler first (`requirePersonApproval`, or its quote store's `spend`), and passes the proof that hands back as `proof`. The kit refuses an old-path intent that carries `approved` without a proof issued in its process, before anything is sent. Each service's tests show its handler refusing, with nothing run, when the person did not allow exactly that call.

One more worker writes through `json` in a person's name with nothing bound, behind a service the rule cannot follow, until it moves to `approvedJson`:

- migros

`pnpm check:worker` holds that list too (`JSON_UNBOUND` in `scripts/web-json.ts`): a listed worker that no longer makes an unbound json call must come off it, and the list never takes a worker that was not on it.

None of the services on either list runs on an engine while it is on it. Moving one is its own change: mark the commit step, add `prepares` where it needs it, build the intent with `approvedWrite(proof, …)`, and take the worker off the list in the same pull request. When the list is empty, the old path goes, with the plain digests.

## Testing a service

A service worker's tests run its site through `web-sessions/testing`: web-sessions' own functions, so its steps, previews, digests, owners and failures are the real ones, with the site's pages scripted by the test instead of a browser and a real site. Each origin of the description is served on 127.0.0.1, and the accounts (`["personal"]` unless `accounts` says otherwise) start signed in. A page is HTML, `{ status, html | json | redirect }`, or a function of the request, so a click can change what the next page shows.

```ts
import { withWebSessions } from "web-sessions/testing";

const orders: string[] = [];
const h = await withWebSessions(shop, {
  "/checkout": `<p class="total">4.80</p>
    <form method="post" action="/order"><button>Place order</button></form>`,
  "POST /order": (request) => {
    orders.push(request.account ?? "nobody");
    return { redirect: "/done" };
  },
});
// placeOrder: go to /checkout, preview the total, click "Place order" (commits: true);
// preview and buy are the service's two functions, as in Writes above.
const shown = await h.run(preview({ total: "4.80" }));
// shown.success.stopped is "preview", and orders is still empty
const bought = await h.run(buy({ total: "4.80" }));
// orders is ["personal"]; buy({ total: "1.00" }) would fail NotAsAgreed with nothing clicked
await h.close();
```

`run` calls as the service worker (`{ worker: "other" }` as another one; `{ caller: "harness" }` makes the test's own calls come as an agent's through the harness, which person-approval requires, while what the called function calls in turn still comes from the worker), and its own functions can be served beside web-sessions with `functions`. `seen` lists every request the site received (method, path, form fields, JSON body, the account its session carries), `typed` what was typed, `tabs` how many were opened and are open, `signOut(account)` ends a session on the site's side and `connect(account)` signs it in again.

## Signing in

- **From the vault.** `login: { username, password, one_time_code? }` gives `secret://` references, never values, to where a password manager keeps the account's login and its one-time-code seed. Only an account manager (Connect, for the person on its page) passes one; a login from any other caller is refused. This worker must be a consumer of those secrets. It fills the site's form, generates the code (RFC 6238), and saves the session. A reference is refused (`NotAllowed`) when it is `env://`, when it names a secret under one of this worker's own names, or when another site or account already signs in with it; forgetting that account frees it. The first sign-in binds the reference to the account, in `secrets`; every later sign-in from the vault checks that binding and never makes one. The user is typed only into a text field, and the password only into a password field, each in a form that submits to one of the site's origins; a description naming any other field types nothing. The binding keeps the hosts the site named when Connect gave the login, and a vault sign-in on a site that names any other host is refused: the account is forgotten and signed in again.
- **By the person.** Without a login, or when the vault can't finish (a captcha, a second factor with no seed), a private tab opens in iii's Browser app with a Continue banner (`browser::handoff`). The person signs in there and presses Continue. The account turns `connected` or `needs_person`, and `on-changed` says which.

## Where things are kept

| What | Where |
| --- | --- |
| Sessions (cookies, localStorage and sessionStorage of the site's origins, and the hosts it was signed in on) | A secret Connect owns, `connect.web.<site>.<account>`, encrypted at rest with Connect and this worker as its consumers; see [Who keeps the sessions](#who-keeps-the-sessions) |
| A visitor's session (a site's signed-out cookies, nobody's account) | iii's `secrets` worker, `web-sessions.<site>._guest`, encrypted at rest with this worker as its consumer |
| Each site's description and owner, and which account each vault login signs in | iii's `secrets` worker, `web-sessions-sites.<site>` and `web-sessions-logins.<digest>`, encrypted at rest with this worker as its consumer, written by compare-and-set; never in `state`. Any worker can still rewrite them (see [Whom it trusts](#whom-it-trusts)) |
| Accounts with their state and the references to their vault login, and each account's next turn | iii's `state` worker, scopes `web-sessions.accounts` and `web-sessions.pace`. No secret |

### Who keeps the sessions

Connect owns a person's accounts and their credentials, a web session among them. An account's session is the secret `connect.web.<site>.<account>`, encrypted at rest with Connect and this worker as its consumers (any worker on the engine can still add itself; see [Whom it trusts](#whom-it-trusts)), empty as `{}`. This worker reads it by that name with `secrets::resolve` and replaces it only with `secrets::compare-and-set` against what it read. Only a sign-in's first save asks Connect where it is (`connect::web-sessions::session`, for the workers in `CONNECT_WEB_SESSION_KEEPERS`, `web-sessions` by default), and that call creates its empty secret. It does so only for an account Connect keeps, which a person makes by pressing Connect on Connect's page; a sign-in for any other account fails its first save (`AccountNotFound`), the account needs its person, and its `fix` says to add it on Connect's page. Every other read, save and forget finds the secret there or treats the account as gone. So an account the person removed in Connect stays removed, even with a run in flight: Connect deletes the secret, then calls `accounts::forget`, and nothing is brought back. Connect never reads the value. It takes an account's state from `web-sessions::accounts::list` (each entry's `state`, `why`, `fix` and `checked_at`), at start, every ten minutes and when an `on-changed` tells it a site changed; `on-changed` is only a hint, since a raise can be refused or fail.

A sign-in on a site Connect keeps no web accounts for (no `web_session` service of Connect's uses it) ends `needs_person` with `sign_in_failed` and a `fix` that says so. Sessions kept under this worker's own name before Connect kept them move at start: each goes into Connect's empty secret by compare-and-set, and this worker's copy is deleted only once Connect's holds one. A site Connect keeps nothing for waits for a later start.

## What it guarantees, and what it does not

- No session, cookie or password is in any of this worker's functions' input or output, in its wide events, or in its traces (it sets `III_DISABLE_TRACE_PAYLOADS`). Page content isn't in its wide events either. A result that holds a session value, such as an endpoint echoing a cookie or a token, is blanked to `[withheld]`. That covers values (and the JSON fields inside stored values, and the credential in a stored `Bearer …`) that look like credentials: 12 characters or more, letters and digits, no space, not an address, an email or a date. A stored time zone, base address or the person's own email stays readable text.
- **What the site hands out is withheld too**, by pattern and best effort (see [What this does not protect against](#what-this-does-not-protect-against)):
  - values under credential keys (`token`, `secret`, `password`, `csrf`, `apiKey`, `authorization` and their kin; `session`, `key` or `auth` when the value reads like a token; never a page cursor such as `nextPageToken`);
  - a JWT or a `Bearer …` anywhere in a text;
  - credential parameters (`token`, `code`, `sig`, `key`, …) and long opaque path segments in links;
  - and, in a read, any `script`, `meta`, `noscript`, `template`, `style`, `link` or frame element, any hidden or password input, and any attribute named like a credential (`data-csrf`, `data-token`).
- **The stock browser's own traces are the browser worker's.** Steps, pages read and the text typed into a sign-in form pass through `browser::*` calls. Run the `browser` worker with `III_DISABLE_TRACE_PAYLOADS=1` so its traces keep no payloads. Its `cookies::*` functions are already not observable.
- **localStorage and sessionStorage values cross the engine** when a session is restored and saved: they go into and come out of `browser::execute`, which unlike `browser::cookies::*` is observable. The browser worker's `III_DISABLE_TRACE_PAYLOADS=1` keeps them out of its traces; an observer of `browser::execute` would see them.
- **`accounts::sign-in` returns the sign-in tab's id**, so the person (or Connect's page) can find it. Anything holding that id and able to call `browser::*` could read the tab once the person has signed in, until it closes (the end of the sign-in, or `sign_in_minutes`).
- **The engine is the boundary.** While a run's tab is open, anything that can call `browser::*` on the engine could read that tab. Anything that can call `secrets::access` can make itself a reader of a session (secrets 0.2), as of every sign-in Connect keeps. Run it on an engine that only trusted workers reach, as for `connect`.
- **Addresses.** Every HTTP call goes through an agent that checks each address as it is dialled, as stock `web` does: no private, local or link-local address, IPv4 carried in IPv6 included, and none written as a number. A site on this machine (`localhost`, `127.0.0.1`) is allowed only when the operator sets `WEB_SESSIONS_ALLOW_LOOPBACK=1` for a stand-in, and a description naming another private address is refused at registration.
- Pace is kept per account in memory and in `state`, so a restart does not reset it; nothing goes below one second between two requests for one account, whatever the setting.
- A tab reads only the cookies its current page is sent, path rules included (stock `browser::cookies::list`). After a run, the cookies of the page it ended on are replaced and every other saved cookie is kept as it was; what a call changed is applied to what is stored by then, so calls that overlap don't undo each other. After a sign-in or a check, every origin and every GET token endpoint on the site's origins is visited once, so a sign-in provider's cookie scoped to its own path is saved too. A cookie only a POST endpoint is sent can't be read while `browser::cookies::list` takes no `urls`.

## Who may act on a site

A site id is its worker's own name, as a service worker is named for its service, so nobody registers a site id that isn't theirs. A worker serving several sites (one per store) has each pinned to it by whoever runs the engine, with `WEB_SESSIONS_SITE_OWNERS` (JSON by site id, such as `{"shop-de": "shop"}`), which also moves a site to a worker renamed. The owner is the name the engine gives the caller, read from the invocation and never from the payload, and two registrations at the same moment are decided by compare-and-set. Every call about a site must come from its owner, except the account functions (`accounts::sign-in`, `check`, `forget`, `list`, `discover`, `discoveries::get`), which the workers in `WEB_SESSIONS_MANAGERS` (comma-separated, `connect` by default) may call too, as a person manages accounts on Connect's page. A call that names no worker may do nothing. `accounts::on-changed` refuses every caller but web-sessions, so nobody can fake an account's state to Connect; observe its successful calls. Agents may call none of it: `agent-guard` denies `web-sessions::*` by default.

How the engine names callers, on iii 0.27.1:

- **A worker** is named by its connection, for a call from one of its handlers and for one made outside any (five fresh processes of one worker each, all named).
- **The `iii call` command line** is `iii-cli:call`, which owns nothing.
- **A call made with this repository's `pnpm call`** names no worker.
- **An agent's call** comes through the agent harness (`harness`, `mcp-server` or `mcp-apps`), which owns nothing, and agent-guard refuses it first.
- **A second live worker under a name already in use** is refused by the engine (`WORKER_NAMESPACE_CONFLICT`).
- **Two workers in one process** can lose the name: a call made outside any handler takes the SDK's ambient invocation, and was seen to arrive named or with no name, never under the other worker's name, since the engine sets the name from the connection. A worker that calls web-sessions runs alone in its process.

What remains open:

- **A name is not an identity.** Once a site's worker has stopped, another program can connect under its name and is its owner to this worker. Owners are as strong as the engine's worker port, as for Connect.
- **The stores are the engine's** (see [Whom it trusts](#whom-it-trusts)). Any worker can rewrite a session, a site's entry, a login's binding (`secrets::set` takes no caller), or an account's state and pace (`state`). The checks on them hold against a service worker that makes a mistake, not against one that rewrites them on purpose.

## Why its own HTTP client, not `web::fetch`

`web::fetch` is iii's way out to the web, and a call that carries a session cannot use it. The session's cookies and the credentials derived from it would travel as the input of a call to another worker, so they would leave this worker and land in that worker's traces and in anything observing `web::fetch`. It takes no proxy per call, so an account's egress route could not apply. Its response headers are one object, which doesn't say how a repeated `Set-Cookie` arrives, so a rotated cookie could be lost. And it cuts a body at its limit instead of refusing it. So the HTTP transport sends from inside this worker, through undici with a check of every address as it is dialled: redirects not followed, bodies streamed up to `most_download_megabytes`, `Set-Cookie` read one by one.

## What this does not protect against

- **Withholding is by pattern and best effort.** A token under a plain key (`data`, `value`, `id`), a short opaque one, a visible input's value, a `data-*` attribute with an ordinary name, a textarea, base64 or JSON nested in a string, or a UUID-shaped key all come back. The boundary is that callers are the engine's own service workers. One that obtains a token can call the site itself, outside the pace, the host binding and the guard.
- **A `go` with a query is a read.** A site whose GETs change things (`/cart/add?id=`, `/logout`, a one-click link) can be changed by a read run. A site description lists as pages only those that change nothing.
- **What a preview binds.** A run's digest covers its steps and its words, but a non-GET `web-sessions::json` call is not a run: it needs no preview, and the service worker's own function is what holds it to the person's allow.
- **The sign-in page is trusted.** The form the description names is checked when the login is typed. A `formaction` on its button, an action a script changes after the check, or a page a user wrote on the same host is not.
- **Pages go through the stock `browser`.** A tab's own requests leave by that worker's egress policy. Only this worker's HTTP calls go through the address guard here.

## What it cannot do yet

- **Another machine or a hosted browser** (`runs_on: device | hosted`): the stock browser drives only a browser on its own machine. A hosted one needs the remote engine proposed in this repository's [upstream notes](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md).
- **An egress route per account** (`egress`, a named route of the `tailscale` worker, such as an exit node a site must see): this needs a proxy per private tab in the stock browser, a proxy address per route, and the same proxy on the HTTP path. Without them such an account fails closed with `RouteUnavailable`.
- **Attaching a file** (an upload from a stock `storage` reference to a file input): no step does it. A service worker whose function needs one refuses it with its own failure, saying the site's pages take a file that web-sessions cannot give them yet.
- **Typing a password by reference**: the password crosses the engine once, in the `browser::act` call that types it. A `browser` change that types a secret by reference would close that.

## Permissions

Agents call service workers, not this worker. `agent-guard` denies `web-sessions::*` by default, and `iii-permissions.yaml` records the same: every function is denied to agents, the event and the settings hook included.

## Observability

Each invocation is one wide event, with the site, the account, the intent, the number of steps and results, the status of a JSON call, and the failure's tag. It never holds a value read from a page.
