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
| `transport` | `http` (default): `web-sessions::json` sends the session's cookies with no page. `page`: it calls `fetch` inside a signed-in tab, for a site that checks the client |
| `contract` | The web-sessions contract the description is written for (now `1`); `defineSite` fills it in, and a description for another is refused |

## Steps

| Step | Does |
| --- | --- |
| `{ do: "go", path }` | Loads a page of the site, at the account's pace |
| `{ do: "click", target }` | Clicks the first visible match as a person's input |
| `{ do: "fill", target, value }` | Replaces a field's value by typing |
| `{ do: "choose", target, option }` | Picks an option of a native select by value or label |
| `{ do: "press", key }` | Enter, Tab, Escape, ArrowDown or ArrowUp |
| `{ do: "wait", target, gone?, timeout_ms? }` | Waits for something to appear, or to go |
| `{ do: "read", as, each?, fields }` | Reads text or attributes into a record, or a list of records with `each`. A hidden or password input always reads `[withheld]` |
| `{ do: "preview", as, each?, fields }` | Reads what the person is to approve before a write, as `read` does, and returns its digest in `previews` (see [Writes](#writes)) |
| `{ do: "expect", css, text, equals? }` | Stops the run with `NotAsAgreed { expected, found }` unless the element says `text` (case and spacing aside): a price the person agreed to, put before the step that commits |
| `{ do: "json", as, method, path, body? }` | Calls one of the site's endpoints from the page; the result is `{ status, body }` |

A target is `{ css }` or `{ text }`, where text is what a button, link or label says. Steps are declarative on purpose: none can read cookies or storage, or run a script of its own.

## Functions

| Function | For | Fails with |
| --- | --- | --- |
| `web-sessions::run` | Steps on the site's pages as an account; results under each step's `as` | `NeedsPerson`, `PageChanged`, `NotAsAgreed`, `NotAllowed`, `TooFast`, `SiteUnavailable`, `UnknownSite`, `RouteUnavailable` |
| `web-sessions::json` | One of the site's JSON endpoints as an account, with no page | the same |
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

- `NeedsPerson { why, fix }`: a payment waits for the person's confirmation (`payment_confirmation`: 3-D Secure, an app on their phone; nothing more is done, the account stays connected, and the service worker reads the order's state afterwards), or the account needs its person, because it was never signed in, the site signed it out, asks for a second factor, shows a captcha, wants them to confirm it's them, or signing in from the vault failed. The account is marked, and every later call fails at once, without opening a browser, until the person signs in again.
- `PageChanged { step, expected }`: the page doesn't look the way the steps expect, so the service worker's steps need updating.
- `NotAsAgreed { step, expected, found }`: an `expect` step found something else (another price), or a `preview` no longer shows what the person approved; nothing after it ran.
- `NotAllowed`: a call from a worker that does not own the site (see [Who may act on a site](#who-may-act-on-a-site)), a login reference that may not sign this account in, a path, an endpoint or an origin outside the site's description (a path with `..`, an encoded slash or a backslash counts as outside), or a page that left the site's origins after a click; nothing was sent there, and nothing more was done.
- `SiteUnavailable`: the site, or the engine's state or secrets, did not answer usefully. A JSON call that gets something other than JSON (a page, a sign-in form) is this too, and none of what came back is returned. A first line guarding against JSON hijacking (`)]}'`) is read past.
- `TooFast { retry_after_ms }`: going on now would be faster than a person, or the site itself answered 429 (its `Retry-After` is passed on).

A JSON call counts as signed out when the site answers 401, or redirects to its sign-in page or to one of its origins that serves no endpoint (its sign-in provider). Any other redirect comes back as an answer. From a page (`transport: "page"`), calls follow no redirect, so a header the description derives never reaches a host a redirect names, and any redirect counts as signed out: describe a page endpoint at its final address. A download redirected to another host is followed once with nothing of the site's, and only to a public address, checked as the connection is made; from a page the browser hides where a redirect goes, so a site whose downloads redirect off-site needs the default HTTP transport. A token endpoint's 401, its redirect to sign in, or OAuth's 400 `invalid_grant` means signed out; any other refusal is `SiteUnavailable`. A site's own token endpoints are never callable through `json`, `download` or a `json` step: web-sessions calls them itself. When the site turns a JSON call away as signed out, its own pages get one chance first: the account's tab opens the site, which renews what it renews on load (an app signing in silently against its identity provider's cookie, a rolling cookie), and the call runs again. When that fails too and the vault holds the login, it signs in once and the call runs again. Never more than that. Calls that change the same account's session save one at a time, each onto the session stored by then, and a call that ends needing its person saves nothing.

## Registering again

A service worker registers its site on every start, and may change its pages, endpoints and selectors. It may not move a site with signed-in accounts to other hosts: that is refused until the accounts are forgotten (the accounts are counted in the site's entry, beside its description), so registering again sends no session, and types no login, anywhere the person did not sign in.

## Signed out

`guest: true` on `run` or `json`, without `account`, acts as a visitor: the public part of a site that refuses non-browser clients. The visitor has a session of its own (its cookies are kept between calls), never needs a person to sign in, and a 401 is an answer rather than a failure. `headers` on `json` adds what the site's pages send that is not the person's credential, such as a visitor's token; a header the site's description derives is refused there.

## Finding the endpoints

Many sites document nothing. `web-sessions::discover` opens the site for the person in iii's Browser app, signed in as the account, with a banner: they use it the way the agent should (without buying or sending anything) and press Continue. `web-sessions::discoveries::get` then lists what the pages called, as method, host and path pattern, ready to copy into `endpoints`. Nothing of a body, a header or a query is kept.

## Writes

A run's effect is read from its steps, never from what the caller says: a step that clicks, presses a key, types, picks an option or calls a non-GET endpoint makes it a write, and the guard is told so. A run with `intent: "read"` that would act is refused before anything is sent. A write says what it does, `intent: { write: "Order 3 items for USD 42.10, delivery Friday" }`, and shows the person a `preview` before its first acting step, or it is refused:

1. The service worker runs the write's steps with no approval. The run stops at the preview and returns what it read under its `as`, its digest in `previews`, and `stopped: "preview"`. Nothing after the preview ran.
2. The person approves exactly those words, through the gate.
3. The service worker runs the same steps again with `intent: { write, approved: previews }`. At the preview the page is read again; the run goes on only if it shows exactly what was approved, and otherwise fails with `NotAsAgreed` before anything commits.

**web-sessions cannot know that a person approved anything.** `intent.approved` is the calling service worker echoing a digest web-sessions computed: it proves only that the page still shows what the digest was made from. A hold (`needs_approval` in a service worker's permissions) is not an approval either. The service worker's own function that spends or sends must succeed only on a person's recorded allow for exactly the preview's words, used once, and must refuse until the gate records one (a person-approval package is where that allow is checked). A digest is bound to the site, the account, the preview's name, every step of the run (those after the preview included) and the words of `intent.write`, so an approval for one account, other steps or other words never passes.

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
- **Typing a password by reference**: the password crosses the engine once, in the `browser::act` call that types it. A `browser` change that types a secret by reference would close that.

## Permissions

Agents call service workers, not this worker. `agent-guard` denies `web-sessions::*` by default, and `iii-permissions.yaml` records the same: every function is denied to agents, the event and the settings hook included.

## Observability

Each invocation is one wide event, with the site, the account, the intent, the number of steps and results, the status of a JSON call, and the failure's tag. It never holds a value read from a page.
