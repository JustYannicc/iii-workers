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

Entry `default-web-sessions` in the default Compose namespace (`web-sessions` when started directly), changed with `configuration::set` while the worker runs. What only whoever runs the engine decides is in the worker's environment, which no worker can write: `WEB_SESSIONS_MANAGERS` (the account managers, `connect` by default), `WEB_SESSIONS_SITE_OWNERS` (site ids pinned to a worker of another name, JSON by site id), `WEB_SESSIONS_ALLOW_LOOPBACK=1` (a stand-in site on this machine, for tests and proofs), and `WEB_SESSIONS_HAND_OVER` (a JSON object from caller worker name to exact bridge origins, including scheme and port; origins use HTTPS, except HTTP may name only `127.0.0.1`, `[::1]` or `localhost`, such as `{"my-service":["http://127.0.0.1:29327"]}`). An unsafe origin refuses configuration loading with its entry index and without echoing the value. The hand-over list is not a setting: only the engine operator may choose where each worker can send cookies. It is a separate exception from `WEB_SESSIONS_ALLOW_LOOPBACK`, which permits stand-in sites only.

| Setting | Default | What it does |
| --- | --- | --- |
| `pace_ms` | `2000` | The least time between two page loads or JSON calls for one account. A site may ask for more, never less, and nothing goes below one second, whatever is set |
| `most_download_megabytes` | `10` | The largest file `web-sessions::download` hands on; every answer travels through the engine as one message |
| `most_wait_ms` | `30000` | How long a call waits for its turn before failing with `TooFast` |
| `max_steps` | `60` | The most steps one run may take |
| `keep_alive_hours` | `12` | How often each connected account is opened to check it and save its renewed session |
| `missed_check_hours` | `1` | The pause before an account is checked again by itself after a check that could not finish, 1 to 24. It doubles with each such check in a row |
| `missed_check_most_hours` | `6` | The longest such a pause gets, 1 to 168, and never longer than `keep_alive_hours` |
| `signed_out_tries` | `4` | How many times an account called signed out is looked at again by itself, 0 to 6, on a site whose description sets `signed_out_may_pass`. `0` makes none |
| `signed_out_tries_hours` | `24` | How long after the sign-out the last of those tries is made, 1 to 168. Each pause is twice the one before, and none is under an hour |
| `sign_in_minutes` | `15` | How long a person has to finish signing in in the browser tab, including a hand-over tab |
| `routes` | `{}` | Where traffic leaves, by site (`linkedin`) for all of its accounts and signed-out calls, or by `site/account` (`linkedin/personal`) for one account, which wins over the site's entry: `{ "runs_on": "engine" \| "device" \| "hosted", "egress"?: "<route>" }`. A site not listed leaves from the engine. `egress` names a route of iii's `tailscale` worker (an exit node such as `home`). Tabs require its SOCKS gate to be held and its SOCKS proxy to use loopback; requests and files require the HTTP gate and HTTP proxy to pass the same checks. `tailscale::egress::verify` must prove the exit address through `expected_by: "list"` or `"tailnet"` within the last minute. Otherwise the call is refused with `RouteUnavailable` naming the route, unless the entry says `"on_down": "direct"`: then its tabs and requests go straight out from the engine and the call's wide event says `went: direct`. `"fail"` is the default. The browser takes a route's proxy only when its operator lists it in the browser's `allowed_proxies`. `routes::for-host` reads site-level entries only. `device` and `hosted` are not available yet (see [What it cannot do yet](#what-it-cannot-do-yet)) |

Agent calls to `configuration::*` are denied by agent-guard and the approval gate. The person's own devices on the engine port, workers the engine runs, and processes running as the engine's user can still change `routes`; those callers already have broader access to the engine, so the setting widens nothing.

## Whom it trusts

- **Workers on the engine are trusted.** web-sessions cannot protect a session or a vault login from another worker on the same engine. Stock `secrets::set` takes no caller, so any worker can rewrite any secret's value. Any worker can also add itself as a secret's consumer and so read it, and any worker can write `state`. What `secrets` gives here is encryption at rest, values nobody reads until a worker adds itself as a consumer, and an `on-changed` on every write. It gives no write protection. A `secrets` worker that checks who may change a secret would close this.
- **Agents are not trusted** and never reach web-sessions: agent-guard denies `web-sessions::*`. Site functions check their caller against the registered owner, account managers may call the account functions, and only the `browser` worker may call `routes::for-host`.
- **Sites and their pages are not trusted.** What a page or an answer carries is withheld by pattern (below); a step runs only on the site's own pages.
- **Addresses are guarded.** Every HTTP call checks each address as it is dialled.
- **Every way to a site asks the account's route first.** A tab, an HTTP call carrying the session, and a file followed off the site each leave through the account's route, and are refused with `RouteUnavailable`, before anything goes out, when that route is not available. That holds for every function and for the hourly check, and it holds again at the moment of the tab or request, so a route changed during a call still stops it. Guest calls use the pseudo-account `_guest` (`<site>/_guest`, else the site's own entry). Through a route, a request's host is resolved on the engine's machine first and refused when it answers a private or local address, since the route's exit node dials it.

What follows is built to this. Checks that read the engine's stores (the owner of a site, a login's binding, the hosts a session was signed in on) keep a careless service worker from doing harm. They do not stop a worker that sets out to rewrite those stores.

## Describing a site

| Field | What it says |
| --- | --- |
| `id`, `name` | The site's id (usually the service worker's name) and its name for people |
| `origins` | Where the site lives, https only (`http://127.0.0.1` and `localhost` for a stand-in). Paths go to the first, or to the one a call names in `origin` (see [One site on several origins](#one-site-on-several-origins)). The session (cookies, localStorage, sessionStorage) is saved for each, so list the site's sign-in provider here too when its cookie keeps the session alive |
| `pages` | The only paths a `go` step may visit. `*` is one segment, a final `**` anything below |
| `endpoints` | The only JSON endpoints a run may call, by method and path, with `origin` for one that lives on another host (an API host). List only what the site's own pages call |
| `apis` | The site's API hosts and what its pages send to them: `auth`, credentials derived from the session at each call (a cookie's value as a header, a token kept in localStorage or sessionStorage, optionally a `field` of its JSON, Google's `sapisidhash`, or a `token` the pages fetch from one of the site's endpoints and keep in memory: an access token from an OAuth refresh, a visitor token from a response header. web-sessions fetches that the same way, through the same transport, keeps it only in its own memory until it runs out (a JWT's `exp`, else `ttl_s`), and fetches it again after a sign-out), and fixed `headers` such as a client name, never a credential. A call to another host carries the site's `Origin` and `Referer`, as a browser's would |
| `apis[].cookie_path` | An optional safe GET path such as `/api/config` on this API origin. After sign-in and checks the browser visits it for cookies alone. Use a path that serves a document and changes nothing. The pages are opened in the order the description lists them, and a check ends at the first that does not load, so list the one a renewal needs first. No query, fragment, wildcard or other host. Requires contract 4. |
| `apis[].login_field` | Optional, for a `cookie_path` that answers JSON: the field that is `true` while the browser holds a login there and `false` when it does not, such as `hasSession`. Read once, right after a sign-in. On `false` the account is connected and `accounts::list` says in `ends_at` when it stops working, since nothing can renew it. No answer, or a page that could not be read, says nothing. Needs no newer contract: an older web-sessions ignores it, so restart the site's worker after upgrading web-sessions |
| `signed_in` | How to tell the account is signed in: an element on a page (`{ path, css }`, optionally with `signed_out`, an element only a visitor sees, which tells a person who is not signed in from a check that cannot tell; it needs no newer contract), or an endpoint (`{ endpoint }`). Optional `redirects` lists same-site path prefixes for `login`, `consent` and `challenge`. With those lists or an exact entry in `pages`, the tab visits the endpoint as a document. The loaded document must be on the same origin and exact path, ignoring the query, without a sign-in form or security check. A status reported for this document must be 2xx. With a missing, zero or stale status, the page alone decides. Use this only for a page visitors cannot see. Other endpoints require a direct 2xx fetch and reject redirects. By default the tab has 20 seconds to return through the site's declared hosts before that fetch. Challenges keep their own reasons. Without a `signed_out` selector, reaching the deadline means signed out only if the last probe saw the tab away from the app. An opaque browser error page or a failed or unfinished last probe gives `SiteUnavailable` and leaves the session alone. When a person finishes signing in, a first check with no reply, a 429 or a server error gets one more turn within the same limit. |
| `signed_in.signed_out` | Optional visible login selector for an API endpoint check. A match that stays visible for a second starts one more paced visit to home. Only a match on both visits confirms sign-out. When the check uses a header from storage, it waits for the declared keys before sending. If the app replaces a refused credential during a redirect, the tab checks the replacement directly. Otherwise it clears the refused keys on the app origin, opens home again and waits for replacements before checking once more. All checks, visits and reading the app's storage share 30 seconds and at most four home visits. No reply, a 429, a server error, a second refusal or an unreadable app gives `SiteUnavailable`. Without a storage header the two visits share 20 seconds and a 429 or server error still gives `check_refused`. The time spent waiting for the account’s turn is excluded from both limits. Running out of time or leaving the declared hosts gives `SiteUnavailable` and leaves the account and session alone. Requires contract 4. |
| `sign_in_at` | For a site whose origins each sign in on their own (one store per country, each through its own provider): which origin signs in on which, `{ "https://www.shop.de": "https://id.shop.de" }`, both among `origins` and written as there, an origin never its own; anything else is refused with `NotAllowed`, which names it. Each named origin is signed in separately; one not named shares the first origin's sign-in. Left out, every origin shares one sign-in, as before. Needs `contract` 3 |
| `sign_in` | The sign-in form (`path`, `username`, `password`, `submit`, `next` for a form that asks for the user first and the password on the next screen, and `code` for a one-time code). It's used to sign in from the vault, and it's the page a person finishes on |
| `ends_by_hand` | `true` when the person has more to do in the tab once they are signed in, such as choosing a profile: web-sessions never ends the sign-in by itself. It waits for their button, or for the tab to be closed. It needs no newer contract |
| `signed_out_may_pass` | `true` when the site sometimes says for a while that an account is signed out though it is not. The hourly job then opens the saved session again a few times over the next hours and looks (see [Checks by themselves](#checks-by-themselves)). It needs no newer contract: an older web-sessions leaves it out, so restart the site's worker after upgrading web-sessions |
| `sign_in_start` | Where a person's sign-in starts, for a site whose form isn't in `sign_in`: `path`, the page to open, and optionally `click`, what to click there when the form has no address of its own. Without either the tab opens the site's home, where the site's own sign-in link can lie under the tab's banner. It needs no newer contract |
| `trouble` | Elements that mean a person is needed (`captcha`, `second_factor`, `confirm_identity`, and `payment_confirmation` for a payment step), beyond the common ones this worker knows: reCAPTCHA, hCaptcha, Turnstile and one-time-code fields |
| `pace_ms` | A slower pace for this site |
| `require_egress` | Accepted and ignored. A site does not choose where its accounts leave: the person does, in the `routes` setting. A call's own `require_egress` is ignored the same way |
| `transport` | `http` (default): `web-sessions::json` sends the session's cookies with no page. `page`: it calls `fetch` inside a signed-in tab, for a site that checks the client |
| `contract` | `defineSite` sends 4 for `cookie_path` or `signed_out`, and 3 otherwise so a worker that would ignore `origin` on a run or JSON call refuses the registration. This version accepts descriptions from 1 through 4, with `sign_in_at` allowed from 3 and `require_egress` from 2. A worker on the contract-1 kit cannot decode `MaybeDone` and must treat an unknown failure as maybe done. |

Upgrade web-sessions before starting a site worker that needs contract 4 because older versions refuse that registration and the kit does not retry a refusal.

## Steps

The tab restores cookies first. For each origin with saved localStorage or sessionStorage, it opens `/robots.txt` so the app can start with its token already in place. If the page fails to load or leaves the origin, the tab takes another turn and tries `/`. Both the page check and the write itself must confirm the origin. Start a run with `go` to choose the page. A run that starts by interacting with a restored page without `go` opens the site's home under the same path and pace rules.

| Step | Does |
| --- | --- |
| `{ do: "go", path }` | Loads a page of the site, at the account's pace |
| `{ do: "click", target, commits?, prepares? }` | Clicks the first visible match as a person's input. A match that is disabled, or that a cookie banner or a dialog covers at its middle, is waited for like one that is not there yet, up to five seconds, then the step fails with `PageChanged`, which names what covers it by tag, and by id and first class where they are short plain names. As in iii's own test, a click that would land on an element around the match, or on its label, still counts as reaching it. `fill` does the same before it clicks into its field. At the step that commits, see [Writes](#writes) |
| `{ do: "fill", target, value, commits? }` | Replaces a field's value by typing |
| `{ do: "choose", target, option, commits? }` | Picks an option of a native select by value or label |
| `{ do: "press", key, commits? }` | Enter, Tab, Escape, ArrowDown or ArrowUp |
| `{ do: "wait", target, gone?, timeout_ms? }` | Waits for something to appear, or to go |
| `{ do: "read", as, each?, fields }` | Reads text or attributes into a record, or a list of records with `each`. A hidden or password input always reads `[withheld]` |
| `{ do: "preview", as, each?, fields, total?, recipient?, published?, removed? }` | Reads what the person is to approve before a write, as `read` does; a write without an approval stops before its committing step, every preview read. `total: { amount, currency }`, `recipient` and `published: { content, audience? }` name its fields that are what a spend pays, to whom a send goes, and what a send with no one recipient publishes and who can see it; `removed: [fields]` names those that say what a deletion for good takes (see [Writes](#writes)) |
| `{ do: "expect", css, text, equals? }` | Stops the run with `NotAsAgreed { expected, found }` unless the element says `text` (case and spacing aside): a price the person agreed to, put before the step that commits |
| `{ do: "json", as, method, path, body?, commits? }` | Calls one of the site's endpoints from the page; the result is `{ status, body }` |

`prepares: true` marks an acting step before the commit as one that only builds what the commit acts on, changes only what the person alone sees and deletes nothing for good (see [Writes](#writes)); every acting step before the commit carries it. `commits: true` marks the one step that makes a write happen: the order button, send, book. A write run must mark exactly one, a step that acts, or it is refused before anything is sent. A failure before it has acted (before it, or at it before its click, typing, key or call: a missing or covered target, a turn that did not come, an endpoint refused before it was sent) means nothing was done, and is passed on as it is. A failure once it has acted is `MaybeDone` (see below). Every `preview` comes before the committing step, and the one that names the total or recipient right before it. `MaybeDone` errs safe: `choose` counts as acted before it finds its option, and `fill` at the click that focuses the field, so it can come back when nothing was sent. Read back either way.

A field reads an element's text, an attribute with `attr` (what the page was sent with), or a form control's live state with `prop`: `checked` (a switch or box now), `value` (a field now) or `selected` (an option now). A preview that reads a control's state is the step right before the commit, so a switch turned over before the commit is what is read. When the attribute and the property disagree (a box the page was sent checked, then turned off), the property is what the control is now and what the commit sends; the attribute is only what the page started with. So a fact the person approves about a control (sharing on or off, a quantity typed in) is always read with `prop`, never `attr`. A target is `{ css }` or `{ text }`, where text is what a button, link or label says. Steps are declarative on purpose: none can read cookies or storage, or run a script of its own.

## Functions

| Function | For | Fails with |
| --- | --- | --- |
| `web-sessions::run` | Steps on the site's pages as an account, on its first origin or the one `origin` names; results under each step's `as` | `NeedsPerson`, `PageChanged`, `NotAsAgreed`, `NotAllowed`, `TooFast`, `SiteUnavailable`, `UnknownSite`, `RouteUnavailable`, `MaybeDone` |
| `web-sessions::json` | One of the site's JSON endpoints as an account, with no page; `origin` as for `run`, or the host of an endpoint declared on another host | the same, but `MaybeDone` |
| `web-sessions::download` | A file the site's pages offer (a ticket's PDF, a receipt), as base64 with its content type; up to `most_download_megabytes` | the same as `json` |
| `web-sessions::sites::hosts` | Page hosts and their owners, only for browser-hints | `NotAllowed`, `SiteUnavailable` |
| `web-sessions::sites::register` | A service worker declaring its site; the first worker to register an id owns it | `NotAllowed`, `SiteUnavailable` (retried by `registered`) |
| `web-sessions::accounts::sign-in` | Pass `again: true` only when the person explicitly asked to sign in again. A connected account otherwise refuses the start. Sign an account in from the vault when a login is given, else by the person in a tab in iii's Browser app; `origin`, one of the site's, for which origin (its sign-in page, on its provider) | `UnknownSite`, `SiteUnavailable`, `RouteUnavailable`, `TooFast`, `NotAllowed` |
| `web-sessions::accounts::can-sign-in` | Whether a sign-in can start now (for `origin`, when given): `{ ready }`, else `why` (`unknown_site` for a manager, `route_unavailable`, `browser_unavailable`) and `reason`; with `route_unavailable`, `route_state` (`down`, `exit_offline`, `starting`, `no_tailscale`, `browser_takes_no_proxy`, `elsewhere`) and the egress `route`'s name, so a page can say something true without reading `reason`. Changes nothing | `UnknownSite` (to a caller that is not a manager), `NotAllowed` |
| `web-sessions::accounts::continue` | Press “I'm signed in” on the account's waiting sign-in tab, as the tab's own button does, from a manager's page: `{ continued }`, with `checking: true` when nothing waited because the sign-in is still going on | `UnknownSite`, `NotAllowed` |
| `web-sessions::accounts::end-sign-in` | End one open sign-in because the person chose to stop, for an account manager only: `{ ended }`. `sign_in` is its `sign_in_id`. The account and its saved session stay as they were before it (see [Ending a sign-in](#ending-a-sign-in)) | `UnknownSite`, `SiteUnavailable`, `NotAllowed` |
| `web-sessions::accounts::check` | During a sign-in, return `signing_in` and leave the attempt alone (the account's route is checked first, so a route that went down refuses with `RouteUnavailable`). Otherwise open the site as the account, let its pages renew the session, save it, and say whether it is signed in; `fresh_until` is when its API token runs out, where the token says. Call it shortly before calls that must not wait for a renewal. An account that is `not_confirmed` has its kept sign-in checked, at most once a minute; with `kept: true` so has a connected one, which keeps its own session unless the site says yes. `kept_check` says what came of it: `confirmed`, `dropped`, `unclear`, or `running` while another check of it goes on, when this call starts none. The answer carries `check_missed` as `accounts::list` does | the same as `run` |
| `web-sessions::accounts::list` | Accounts of the sites the caller registered (every site for Connect), with their state, never their sessions, with `check_missed: { since }` on a connected one whose checks could not finish since then, with `looks_again: true` on one called signed out that is still looked at again by itself (see [Checks by themselves](#checks-by-themselves)), and with `kept_sign_in: { since, checking? }` on one that has a sign-in kept as not confirmed, whether or not it is connected; and each of those sites (and the one asked for) with its `origins` and `sign_in_at`, so Connect can offer a sign-in for each origin |  |
| `web-sessions::accounts::discard` | Drop the sign-in kept as not confirmed, for an account manager only: `{ discarded }`. The account's own session stays, and is checked so that the account is connected on it where it still works | `UnknownSite`, `SiteUnavailable`, `NotAllowed` |
| `web-sessions::accounts::forget` | Forget an account's session, and a sign-in kept beside it | `UnknownSite`, `NotAllowed` |
| `web-sessions::discover` | Open the site in a private tab for the person, signed in as an account or as a visitor, and record which JSON endpoints its pages call while they use it | `UnknownSite`, `NeedsPerson`, `RouteUnavailable`, `NotAllowed` |
| `web-sessions::discoveries::get` | What the last discovery saw: method, host, path pattern (ids as `*`), statuses. Never a body, header or query | `UnknownSite`, `NotAllowed` |
| `web-sessions::routes::for-host` | For iii's browser filtering proxy: before dialing a host, return the engine route, its proven site-level SOCKS route, or a refusal | `NotAllowed` |
| `web-sessions::routes::list` | Which egress route each registered site and account is set to, only for apps, which draws it. What the setting says, never whether traffic took it | `NotAllowed`, `SiteUnavailable` |
| `web-sessions::accounts::on-changed` | Event: an account turned connected or needs_person, its checks began or stopped being missed, the last look at one called signed out left it so, or a sign-in kept as not confirmed came, went, or began or ended being checked. It carries `check_missed` and `looks_again` as `accounts::list` does; of a kept sign-in only the list tells. Observe it |  |
| `web-sessions::hand-over::start` | For the site's owner: open a private sign-in tab, then send only the named cookies to its operator-listed bridge when the tab reaches `sign_in.done` | `UnknownSite`, `NotAllowed`, `RouteUnavailable`, `SiteUnavailable`, `CallFailed` |
| `web-sessions::hand-over::status` | Read the state or sanitized bridge result of a hand-over this worker started | `NotAllowed` |
| `web-sessions::hand-over::cancel` | Cancel a waiting hand-over this worker started and close its tab | `NotAllowed` |
| `web-sessions::hand-over::on-done` | Event: a hand-over was submitted, refused, cancelled or expired. Observe it | `NotAllowed` |

### Handing a session to a bridge

`hand-over::start` is for a service whose login needs a person's browser session but whose bridge provides the next login step. The site's owner starts it with the bridge bearer as a `secret://NAME` reference; the first hand-over binds that reference to the selected site and account (or `_guest` when `account` is omitted), as for the worker's other vault logins. Later calls cannot reuse that reference for another site or account. The tab opens in iii's Browser through the site's account route. When the site reaches the `sign_in.done` URL pattern, web-sessions reads only the declared cookies from the site's origins, sends them once as JSON with `Authorization: Bearer` to the matching origin in `WEB_SESSIONS_HAND_OVER`, and closes the tab. Bridge origins must be exact HTTPS origins, or exact HTTP origins on the literal loopback hosts `127.0.0.1`, `[::1]` or `localhost`; the same rule is checked again at `hand-over::start`. A missing or ambiguous cookie refuses with the field name only. `local_storage` and `request_header` fields are refused. Redirects from the bridge are not followed.

The bridge receives working session credentials and may store them in its database. The operator's per-worker origin list chooses which bridge receives them; include only the bridge you intend to trust with those cookies. web-sessions does not save these cookies in Connect or its own stores, log them, or include them in function results, wide events or traces. A refused bridge response uses a fixed reason with its HTTP status; only an `errcode` matching `^[A-Z][A-Z0-9_]{0,63}$` is included, and the bridge's free-text error is discarded. A submitted next step is returned only when `type` matches `^[a-z][a-z0-9_.-]{0,63}$` and its optional `step_id` and `user_login_id` match `^[A-Za-z0-9_.:@-]{1,200}$`; anything else is refused with a fixed reason. For a completed login, the same checks apply to `complete.user_login_id`, returned as `next.user_login_id`. A hand-over that cannot start can report `SiteUnavailable.kind` as `setup` for a missing, empty or forbidden credential, or `temporary` for an outage. This sanitized status is also what `web-sessions::hand-over::on-done` announces. A worker that needs to react after completion can observe the event instead of polling status.

A manual Reconnect keeps the last successful account check and the saved session until a replacement succeeds. An unsuccessful tab reports its own result in `sign_ins`. After a restart the tab is gone and the prior check is still available. Older versions stored an open Reconnect as an ordinary sign-in. If the worker stopped with one open, the account stays unavailable until you check it or sign in again. A fresh check of the saved session can change it.

While an account is `signing_in`, ordinary calls return `SiteUnavailable`. If the worker restarted during sign-in, use `web-sessions::accounts::check` to check the account or start a new sign-in. A check leaves a live attempt alone.

An hourly job opens each connected account whose last check is older than `keep_alive_hours`, saves its renewed session, signs it in again from the vault where it may, and marks the rest `needs_person`. It also ends sign-ins kept as not confirmed after seven days and checks one again after its site's description changed (see [A sign-in that could not be confirmed](#a-sign-in-that-could-not-be-confirmed)). An account whose route is not available (a route that is down, another device, a hosted browser) is never opened by it, so the site never sees that account from the engine's own network.

### Checks by themselves

**A check that could not finish** (the page did not open, the browser did not answer, a site checked by an element showed an error page with 429 or a server error, or an app checked through its API never settled and the check gave `SiteUnavailable`, as `signed_in` under [Describing a site](#describing-a-site) says) says nothing about the account, so its `state` and `checked_at` stay as the last finished check left them. The account says `check_missed` with the time of the first such check. The hourly job checks it again after about 1, 2 and 4 hours and then every 6, never further apart than `keep_alive_hours`. A check somebody asks for runs at once and never puts off the next one. A Reconnect of a connected account counts as a missed check when the last check made in its tab got no answer or an error page (`check_refused`, or `sign_in_unavailable` on a site checked by an element): the account was connected before it, and stays so. It does not when that check could not tell, when it said yes and the session could not be saved, or when no check was made, as when the tab did not open. The first check that finishes ends it, whatever it says, and so does a call whose own renewal finds the account signed in, though `checked_at` stays that of the last check. A page that asks for the person, such as a captcha or a second factor, is an answer: the account needs its person, and no check follows by itself. A route that is not available is no visit and no missed check, and neither is a check that came too soon after another request and opened no page. One that the account's pace cut off after its first page, because the next turn was further away than `most_wait_ms`, is a missed check. Observers hear when checks begin to be missed and when one finishes again, not of each one between.

In a check outside a Reconnect, a site that refuses the check has answered, and the account then needs its person. On a site checked by an element (`css`), a page without it reads as `signed_out`. An error page with 429 or a server error, on the site or where it sent the tab, says nothing of who is signed in and is a missed check, unless it shows the element or asks to sign in (the `signed_out` element, a sign-in form, or a captcha or a code at its sign-in provider). Right after a login from the vault it is `sign_in_failed` instead, so that the hourly job does not type the login again. Where the tab opens the endpoint as a page, a 4xx or 5xx status gives `check_refused`. Where the endpoint is called directly, a 429 or a server error gives `check_refused`, no reply gives `sign_in_unavailable` and any other refusal `signed_out`. Of the direct calls, only one with both a `signed_out` selector and a header from storage counts no reply, a 429 and a server error as a missed check.

**An account called signed out** on a site with `signed_out_may_pass` is looked at again by the hourly job, by default about 2, 5, 11 and 24 hours after the site said so. Each try opens the saved session as a check does. It types nothing, presses nothing and uses no login from the vault. A yes connects the account. Anything else leaves the account's state, its reason and its session as they were. While a look is still to come, the account says `looks_again: true`, so that whoever tells its person can wait (Connect does, for up to six hours). It goes once the last look is over, which observers hear of; the looks before it raise no event. A captcha, a second factor or an identity check ends the tries, and so does a new sign-in. An account whose sign-in is kept as `not_confirmed` is not tried this way.

The times are to the hour, since the job runs once in each. Two jobs at once count one missed check and make one try. A clock set back ends such a pause rather than lengthening it.

**Failures say what happens next, and nothing is retried in a loop.**

- `NeedsPerson { why, fix, check_status?, acted? }`: a payment waits for the person's confirmation (`payment_confirmation`: 3-D Secure, an app on their phone; nothing more is done, the account stays connected, and the service worker reads the order's state afterwards), or the account needs its person, because it was never signed in, the site signed it out, asks for a second factor, shows a captcha, wants them to confirm it's them, or signing in from the vault failed. A consent page means `consent`, an unrecognised destination `unexpected_redirect`. If the wait ends or the tab closes before sign-in can be confirmed (`sign_in_incomplete`), start again. If the site refuses the check (`check_refused`, with its numeric HTTP `check_status`), try later. If the server cannot check or save the sign-in (`sign_in_unavailable`), retry and ask the operator for help if it persists. If the person signed in and the check could not tell whether it worked (`not_confirmed`), the sign-in is kept and can be checked again. The account is marked, and every later call fails at once, without opening a browser, until the person signs in again. With `acted`, steps of the run had acted (a cart built, a coupon applied) before it stopped: they may have changed something, so read back. A run with an acted step is never renewed and run again on its own.
- `PageChanged { step, expected }`: the page doesn't look the way the steps expect, so the service worker's steps need updating.
- `NotAsAgreed { step, expected, found, acted? }`: an `expect` step found something else (another price), or a `preview` no longer shows what the person approved; nothing after it ran. With `acted`, steps marked `prepares` before it had acted (a cart built): nothing was committed, but read back what they changed. `PageChanged` carries `acted` the same way.
- `MaybeDone { step, committed, cause, needs? }`: the run failed at `step`, for `cause`, after the step marked `commits` had acted, or once every step of a write had run and saving what came after failed. The order, the message, the booking may have happened: read the site back (the order list, the sent folder) before trying again, and tell the person it may be done. Never run it again blind. With `needs` (signed out, a captcha) the account is marked as for `NeedsPerson`, and the tab's session is not saved over the stored one. A payment waiting for the person's confirmation stays `NeedsPerson payment_confirmation`. A call that ended any other way after its step acted (the caller's own timeout, an interrupt, a defect: the caller sees `CallFailed`) is not converted and says nothing either way: unknown, read back before trying again.
- `NotAllowed { code? }`: a call from a worker that does not own the site (see [Who may act on a site](#who-may-act-on-a-site)), a login reference that may not sign this account in, a path, an endpoint or an origin outside the site's description (a call's `origin` included), an approved write run on another origin than it was approved for (a path with `..`, an encoded slash, a backslash or a control character counts as outside: some sites read an id line by line, so a line break is refused as it is or percent-encoded, and with it an ordinary name with a `%` before 00 to 1F, such as `90%10`; use the item's id, or rename it on the site), or a page that left the site's origins after a click; nothing was sent there, and nothing more was done.
- `SiteUnavailable`: the site, or the engine's state or secrets, did not answer usefully. A JSON call that gets something other than JSON (a page, a sign-in form) is this too, and none of what came back is returned. A first line guarding against JSON hijacking (`)]}'`) is read past.
- `TooFast { retry_after_ms }`: going on now would be faster than a person, or the site itself answered 429 (its `Retry-After` is passed on).

A JSON call counts as signed out when the site answers 401, or redirects to its sign-in page or to one of its origins that serves no endpoint (its sign-in provider). Any other redirect comes back as an answer, with its status and no body. From a page (`transport: "page"`), calls follow no redirect, so a header the description derives never reaches a host a redirect names, and any redirect counts as signed out: describe a page endpoint at its final address. A download redirected to another host is followed once with nothing of the site's, and only to a public address, checked as the connection is made; from a page the browser hides where a redirect goes, so a site whose downloads redirect off-site needs the default HTTP transport. A token endpoint's 401, its redirect to sign in, or OAuth's 400 `invalid_grant` means signed out; any other refusal is `SiteUnavailable`. A site's own token endpoints are never callable through `json`, `download` or a `json` step: web-sessions calls them itself. When the site turns a JSON call away as signed out, its own pages get one chance first: the account's tab opens the site, which renews what it renews on load (an app signing in silently against its identity provider's cookie, a rolling cookie), and the call runs again. On a site with `signed_out`, if the check confirms sign-in but the repeated GET still says signed out, the call fails with `SiteUnavailable` and the account stays connected. Otherwise, when renewal fails and the vault holds the login, it signs in once and the call runs again. Never more than that. A JSON call that is not a GET is sent once: answered as signed out, it fails `NeedsPerson` with `acted: [1]`, since it may have done what it asked, and is never renewed and sent again. Calls that change the same account's session save one at a time, each onto the session stored by then, and a call that ends needing its person saves nothing.

## One site on several origins

A site can live on several origins: Audible is `www.audible.com`, `www.audible.de` and so on, each signing in through `www.amazon.<tld>`, and a worker owns one site. `run`, `json` and `download` (and the kit's `run`, `json`, `download`, `approvedWrite` and `approvedJson`) take `origin`, which must be exactly one of the site's `origins`, or the call is refused with `NotAllowed` and nothing sent. It is the call's home: its pages, `go` steps, relative paths and endpoints without an `origin` of their own resolve against it, and the signed-in check, the renewal on load and a sign-in from the vault happen there. Left out, it is the first origin, as before. On `json` and `download`, the host of an endpoint the description declares on another host (an API host) still picks that endpoint, as before.

- **An approved write is bound to its origin.** `approvedWrite(proof, { …, origin })` puts the origin on the approval, and the kit and web-sessions both refuse to run it on any other, with nothing sent; an approval that names none is for the first origin. A json write's approval covers its `origin` with the rest of the request.
- **One account, one session, every origin it signed in on.** A person has one account per site; its session holds the cookies of each origin it has signed in on. On a site with `sign_in_at`, the session records which origins it was signed in on (a session from before records none and counts as the first origin's), a sign-in on one origin keeps the others, and a call on an origin it was never signed in on fails `NeedsPerson { why: "never_signed_in" }` before any page is opened, its `fix` naming both (`signed in on https://www.audible.com and not on https://www.audible.de`). The account is not marked: it still works where it is signed in. `accounts::check` and the hourly job check it on the first origin it was signed in on.
- **Signing in for an origin.** `accounts::sign-in { site, account, origin }` signs the account in on that origin: the person's tab opens the sign-in page of its provider (`sign_in_at`), or of the origin itself; a vault sign-in uses the same form. Only the origin and its provider are visited to save the session; the other stores' cookies stay as they were.

## Registering again

A service worker registers its site on every start, and may change its pages, endpoints and selectors. It may not move a site with signed-in accounts to other hosts: that is refused with `NotAllowed` and `code: "hosts_move_while_signed_in"` (which a service worker can tell the person about) until the accounts are forgotten (the accounts are counted in the site's entry, beside its description), so registering again sends no session, and types no login, anywhere the person did not sign in.

## Signed out

`guest: true` on `run` or `json`, without `account`, acts as a visitor: the public part of a site that refuses non-browser clients. The visitor has a session of its own (its cookies are kept between calls, and dropped when the site is described with other hosts), never needs a person to sign in, and a 401 is an answer rather than a failure. When a session cannot be saved after a read or a `json` call that worked, the answer still comes back and the failed save is logged. `headers` on `json` adds what the site's pages send that is not the person's credential, such as a visitor's token; a header the site's description derives is refused there.

## Finding the endpoints

Many sites document nothing. `web-sessions::discover` opens the site for the person in iii's Browser app, signed in as the account, with a banner: they use it the way the agent should (without buying or sending anything) and press Continue. `web-sessions::discoveries::get` then lists what the pages called, as method, host and path pattern, ready to copy into `endpoints`. Nothing of a body, a header or a query is kept.

## Writes

A run's effect is read from its steps, never from what the caller says: a step that clicks, presses a key, types, picks an option or calls a non-GET endpoint makes it a write, and the guard is told so. A run with `intent: "read"` that would act is refused before anything is sent. Opening a page, a GET call and a download count as looking, not acting; a site that changes something on a GET (a confirmation link) is opened with that `go` marked `commits: true`, which makes it the write's commit, and no run opens it: nothing compares the address with what the person approved, so click the link on the page that shows it. A write says what it does, `intent: { write: "Order 3 items for USD 42.10, delivery Friday" }`, marks the one step that makes it happen with `commits: true`, and shows the person every `preview` before that step, or it is refused.

**What each side proves.** web-sessions proves that, in this run, the page showed exactly the facts the write's approval was built from, right before the step that commits it. It does not know whether a person approved anything. That a person approved exactly those facts is `person-approval`'s, in the service worker's handler, and that it happens once rests on person-approval's receipt: the same facts can be replayed as often as a caller likes without it. A spend, send, physical act or deletion for good cannot build its write without calling `requirePersonApproval` first: `approvedWrite` takes the proof that call hands back, and nothing else makes one. A json write in a person's name is bound the same way, with `approvedJson` (below). A non-GET `json` from a function marked `nobody_else` (a write that is the person's alone, such as enrolling them in a free class) stays allowed. An approval is built with `approvedWrite` from person-approval's proof, or not at all.

A service worker writes in one way, with two functions and the same steps and words in both:

- **Its preview function** runs the write's steps with no approval. The steps before the commit run, the ones that build the cart included, every preview is read, and the run stops before the step that commits, with `stopped: "preview"` and what each preview read under its `as`. The service worker shows that to the person.
- **Its function that spends, sends, acts or deletes for good** asks for the person's approval first, then takes the facts the person approved as its own arguments. It calls `kit.approvedWrite(proof, { account, steps, write, shows })` with the proof `requirePersonApproval` handed back, where `shows` is what each preview must read, rebuilt from those arguments, and the steps and words are the preview run's. At each preview the page is read again, and the run goes on only if it shows exactly those facts; otherwise it fails `NotAsAgreed` before the commit.

**Nothing before the commit may spend, send, delete for good, or hold something another person sees.** The preview run acts before the person has approved anything, so every acting step before the commit is marked `prepares: true` by the site's author, who says with it that the step only builds what the commit acts on (a cart, a form), changes only what the person alone sees and deletes nothing for good; an acting step before the commit without the mark is refused before anything is sent. A seat reservation, a message, a booking held for a while, anything that spends, that someone else sees or that the person cannot get back, is the commit or comes after it, never before. The steps that build the cart run in both runs, so they must leave the same cart each time (set a quantity, not add one); if they do not, what the preview reads differs from what was approved, and the write is refused. A preview run the person never approves leaves behind what its `prepares` steps did (a cart with the items in it), which is why they may change nothing anyone else sees.

**What the preview does not read is not compared.** So the approval holds the terms that matter, by the contract's own mark: a spend needs exactly one preview that names what the person pays in total (`total: { amount, currency }`, two of its fields), a send one that names to whom it goes (`recipient`), and the approved facts must carry them. A send with no one recipient (a profile's headline, a public post) names what it publishes instead: `published: { content: [fields], audience? }`, the fields holding the text as it will read once committed (read a typed field's `prop: "value"`), and, where the page shows it, the field saying who can see it. Where the page does not show who can see it, the service worker says so in `approvedWrite`'s `audience` ("everyone who sees the profile"), which must be one of the arguments the person approved; it is approved, not read, and a stated audience beside a preview that reads one is refused. A deletion for good (`onBehalf: "deletes_for_good"`) needs one that names what goes: `removed: [fields]`, the fields holding its name or date; at least one has to tell the person something: a letter or a digit they can see, and not only an id, so what is named with emoji or signs alone needs a date or another name beside it. No term may be blank. Whatever the mark, the write commits on the page that preview read: from the commit on, a json step that is not a GET, or an address whose opening is the commit, is refused, in the preview run already, since nothing compares what it sends with what the person approved. `approvedJson` is for a request of the write's own. That preview is the step right before the commit, with nothing at all between them (no wait, read or call either, since a page's own timer or recalculation could change the price while the run waits), so what was read is what is committed. Every element those fields match, shown or hidden, must read the same, or the run fails `PageChanged`: a hidden leftover with another amount is never what is read. A fee, shipping or a second charge outside the items then changes the total, and the write is refused. A site that shows no total (or no recipient) cannot be written to this way: `approvedWrite` refuses with the reason.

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

`approvedWrite` takes person-approval's proof (`PersonApproved`), which only `requirePersonApproval` makes once the gate's receipt is spent, so a write cannot be built before the approval or without it; a copy of a proof, or one from another process, is refused. It reads the mark from the proof's contract and builds writes for functions marked `spends`, `sends`, `acts_physically` or `deletes_for_good`, the ones a person approves call by call; a function marked `sends_to_person` or `nobody_else` gets no approved write from it yet. Every fact `shows` holds must be one of the arguments the person approved, as the proof carries them, or the write is refused: a handler cannot approve one thing and show another.

`approvedWrite` puts the person's approval on the run as person-approval's proof carries it: the function they approved and its mark, the arguments they approved, and what each preview must show. There is no digest to recompute. web-sessions checks the approval itself before anything is sent: the function is one of the site owner's own, marked `spends`, `sends`, `acts_physically` or `deletes_for_good`, every fact a preview must show is among the approved arguments, and the terms are among them. At each preview the page must read exactly what the approval says it shows, field for field, as the page's own text. The kit takes an approved write only for the account, steps and words it was built for. That a person approved at all is person-approval's, in the service worker's handler: web-sessions sees only that the approval it was given holds together.

**At the commit, before it acts**, its click must reach its target (one that is missing, disabled or covered is waited for, up to five seconds), the tab must still be on the page the preview right before it read, and that preview, read again, must read the same: a price a page's own script moved, or a tab it moved elsewhere on the site, stops the write with nothing done (`NotAsAgreed`, `PageChanged`). Then the write's approval is spent: `approvedWrite` and `approvedJson` give each write a nonce, and web-sessions records it as used in iii's state right before the commit acts (a json write: right before it is sent). Before that, a target that stays missing, disabled or covered fails the step with `PageChanged` and leaves the approval unspent. After it, the target gets one look and no wait: if it is missing, disabled or covered at that look, nothing is clicked, but the approval is used up, and the failure says so. The same approval run again is refused with nothing done; the person is asked again.

### Json writes

A write through one of the site's own endpoints has no page to read, so what is compared is what is sent. The function asks the person first, then builds the request with `kit.approvedJson(proof, { account, method, path, query?, body?, origin?, binds, terms, audience?, named?, fixed? })` and sends what it hands back with `kit.json(intent)`:

- `binds` holds the facts the person approved, rebuilt from the function's own arguments, by where the request holds them: a JSON pointer into the body (`/total/amount`, `/items/0/id`), a path placeholder (`{lesson}`) or a query value (`?date`). Each must be one of those arguments (a number counts in its decimal form, so bind `String(id)`), and the request must hold exactly it there, or the write is refused.
- `path` may hold `{name}` placeholders, filled from `params` (`{ lesson: "800001" }`), each as one percent-encoded path segment; every placeholder needs a value and every value fills one. What is sent, and what the approval covers, is the filled path. An endpoint whose body is empty (`{}`) binds its path or query instead.
- `terms` names which bound places are the write's terms, as a preview names its fields: `total: { amount, currency }` for a spend, `recipient`, or `published: { content, audience? }` for a send, `removed: […]` for a deletion for good, with `audience` stated when nothing bound says who can see it.
- A deletion for good is held to more. Every value it sends (in the body, the query and the path) is bound, or named in `fixed: ["/confirm"]` as the worker's own and the same in every call, a query written into `path` is refused, and every key of an object that is bound must be among the approved arguments too (as a value or a name there), since a key can be the id that goes. Three things stay the author's word, which nothing checks: that a value in `fixed` never changes, the rest of the written `path`, and the field names in a bind's own pointer. A null, an empty list or an empty object is never covered by a bind, since `{ "ids": [] }` can mean all of them. And it tells the person what goes: where the request holds only an id, `named` says its name or date, one of the arguments the person approved. web-sessions cannot compare `named` with anything sent, so the function reads it from the service before it deletes. For the other marks, what is not bound is the worker's to answer for.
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

`pnpm check:worker` holds it: in a worker on web-sessions, the handler of a function marked `spends`, `sends`, `acts_physically` or `deletes_for_good`, and every function of the worker's own it reaches (in its file, or through a relative import), makes no json call but a GET written as such, or one given what `approvedJson` built. A call behind a service the handler yields (a `Context`) is not followed.

## Testing a service

A service worker's tests run its site through `web-sessions/testing`: web-sessions' own functions, so its steps, previews, approvals, owners and failures are the real ones, with the site's pages scripted by the test instead of a browser and a real site. Each origin of the description is served on 127.0.0.1, and the accounts (`["personal"]` unless `accounts` says otherwise) start signed in. A page is HTML, `{ status, html | json | redirect }`, or a function of the request, so a click can change what the next page shows.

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
- **By the person.** Without a login, or when the vault can't finish (a captcha, a second factor with no seed), a private tab opens in iii's Browser app with a button, “I'm signed in” (`browser::handoff` with `confirm_label`; a browser worker that doesn't know the label shows its own word). The person signs in there. The worker looks at the open page every two seconds, never moving it, and once it shows that they are in, it runs the site's own check. Only a yes ends the sign-in: the session is saved and the tab closes. A page shows it, in two looks in a row, by the `signed_in` element, by being the endpoint's own page for a check that opens it, or by the storage keys the description's `auth` names. For a site with a `sign_in` form, five looks in a row at one of the site's `pages` after that form are enough too. A page that asks for a name, a password or a code, shows a captcha or a security check, or lies on another host is left alone. After a no, or a check that cannot tell, the tab waits on, and one tab starts at most three such checks by itself. With `ends_by_hand` it starts none. The button, in the tab or beside the account in Connections, starts the same check in case nothing happens. Pressed on a page that is still part of signing in, it says so and leaves the page as it is; pressed again on the same page within 30 seconds, the site is asked, and if nobody is signed in the banner says that too, on the sign-in page. A page that only waits, as for an approval on a phone, is left alone the second time too, since asking the site leaves it; a third press asks. There, presses up to five minutes apart count. When the time is up the tab is checked once more. When it is closed, what the site's page last held is put to the check in a tab of its own, for a site that keeps all of a sign-in on its first origin. A yes connects the account, and a sign-in that looked finished and could not be confirmed is kept; for any other, a closed tab is an unfinished sign-in. The tab ends only once the account is signed in, its time is up or it is closed. Starting again replaces the previous attempt, and opens its tab once that one is closed. Only the current tab can take the press or save its result. The account turns `connected` or `needs_person`, and `on-changed` says which. The answer names the tab (`tab`, its browser session id) and until when it waits (`expires_at`, `sign_in_minutes` from the moment it opened). A page can take the person straight to it: the console opens the Browser app on that tab at `<console>/#/worker/browser/browser?context=` followed by `encodeURIComponent(JSON.stringify({ sessionId: tab }))`.

### A sign-in that could not be confirmed

A site's check can be wrong while the person is signed in. So when they pressed “I'm signed in” and the check says no or cannot tell, the page decides. It is a real no when it visibly shows the site's sign-in form, a captcha, a second factor, an identity check, a consent page or the `signed_out` element the site declares: nothing is kept, and the tab asks the person to finish. When its time is up on such a page, the account needs its person, with `sign_in_incomplete` or what the page asked for as its `why`. A page that turns signed-out only after the check took a refused token from the app is no such no, and neither is the `signed_out` element of an endpoint check that did not confirm it on both visits, such as one that ran out of time. Otherwise the sign-in is kept, as is one the check confirmed but whose page moved before it could be saved, and the account needs its person with `why: "not_confirmed"`.

- **Only a whole sign-in is kept.** The app's own page, on the site's first origin with or without `www.`, must have been read, and hold every storage key the description's `auth` names. It is read before the check, which may clear a token the site refused. When a part is missing the tab stays open and it asks the person to press the button again, within the time limit the sign-in started with. Nothing is saved until it is whole.
- **It never stands in for the account's session.** It lies beside it. An account whose old session still works stays connected on that one, and the tab's own result says `not_confirmed`. No `run`, `json` or `download` opens a kept sign-in.
- **A large session.** iii's secrets worker keeps at most 64 KiB in one secret, and a site's pages can keep megabytes in the browser. A session over 32 KiB is kept compressed, which an older web-sessions reads as signed out. If it still does not fit, entries of `localStorage` and `sessionStorage` are left out until it does, large caches first (one with `cache` in its name whatever else that says) and those named like a credential last. A connected account's own session gives up nothing for an unconfirmed sign-in: one that does not fit beside it is not kept. The old session of an account that is not connected makes room for it first, all but what is named like a credential. Cookies and the keys the description's `auth` names never are, and a session that is too large even so is not saved (`sign_in_unavailable`). The wide event gives `web.session_bytes`, `web.session_entries_left_out` and `web.session_too_large`, and `web.failed_at` names the step that ended a sign-in.
- **Only a check opens it.** `accounts::check` on a `not_confirmed` account opens it in a new tab and puts it to the site's test, at most once a minute (`TooFast` says how long is left). It is also checked before an account whose own session ended is marked signed out. A yes makes it the account's session. Where it is no yes, an older session of the account is tried before the person has to sign in again, and so it is after a discard. A sign-in form or the `signed_out` element (an endpoint check's own, once confirmed on both visits) deletes it, unless the page shows them only once the check took a refused token away: then it stays unsure, and ends after its seven days or with a new sign-in. A captcha, a second factor or an identity check shown to that tab does not, since nobody is there to answer it. After a check that cannot tell, what the tab holds then is kept in its place, such as a cookie the site turned over; not when its page asks to sign in or cannot be looked at, since that may be a visitor's session, and the site's other origins keep what they had where theirs does.
- **The list says that one is kept**, and while it is checked (`kept_sign_in`). Observers hear of each of these changes, of a check's end even when nothing else changed. One check runs at a time. Whether one runs is known only to the process that makes it, so after a restart none is shown, and observers are told to read again.
- **By itself it is checked only after the site's description changed** in what the check depends on, once for each change and not within six hours of the last check.
- **Its hosts are fixed.** When the description names a host the person did not sign in for, it is not opened, and they sign in again.
- **It ends** after seven days (from then on nothing opens it; the hourly job deletes it), when a sign-in connects the account, when a newer one replaces it, with `accounts::discard`, or with the account.

**Upgrading.** A service worker built before `not_confirmed` existed cannot read an answer that carries it: its call fails as `CallFailed`, though nothing was sent. So restart every worker that imports `web-sessions/site` or `web-sessions/contracts` on this version before web-sessions itself. An older Connect reads it, and asks the person to sign in again.

The check's wide event says yes or no, under `web.check`, to what this worker's own code looks for: the signed-in element, the signed-out element, the sign-in form, whether the tab is on the site and on the expected path. It holds nothing the page says and no address.

### What a started sign-in returns

When a tab opens, `accounts::sign-in` also returns a random `sign_in_id`. Account managers can match it to an entry in that account's `sign_ins` on `accounts::list`. Each entry gives `id`, `state` (`connected` or `needs_person`) and an optional reason code `why`. Starting again finishes the previous tab as `sign_in_incomplete` before announcing the new attempt. A late answer from the old tab cannot change either result. Completed outcomes stay in memory for ten minutes, up to 2,000 across accounts, and are forgotten on restart or account removal. When a restart interrupts a Reconnect, the saved account still names that attempt. Its manager sees `sign_in_incomplete` for that id until the next check or sign-in replaces the record. Managers can request `include_active: true` to read `active_sign_in` on each account. It names the live attempt or returns `null` when none is active. While its tab is open, `active_tab` names the browser session and `active_until` when it stops waiting. Other callers get neither the id nor the results. Finishing a tab raises the account change hint even when the previous tab had the same outcome.

### Ending a sign-in

`accounts::end-sign-in { site, account, sign_in }` closes the tab of exactly that sign-in, while it waits for the person. A connected account stays connected with its last check. One that needed its person needs them for the same reason as before, also after several tries in a row. One that was new says `never_signed_in` and stays listed until it is forgotten. A sign-in kept earlier as not confirmed stays too. When the account waits on that one and it went meanwhile, as when a check of it said no, the account's own session is tried right after the answer, and it needs a new sign-in only where that is over. When nothing answers then, the hourly job tries it. The ended sign-in gets no entry in `sign_ins`, since it did not fail, and saves nothing later.

`ended: false` changes nothing. The tab was still opening, the site was being asked whether the sign-in worked, or that sign-in was replaced or over: read the account again. When the account cannot be saved the call fails with `SiteUnavailable` and the tab goes on waiting. Closing the tab in iii's Browser app is not the same: the site is then asked once more, since the person may have closed it because they were done.

## Where things are kept

| What | Where |
| --- | --- |
| Sessions (cookies, localStorage and sessionStorage of the site's origins, and the hosts it was signed in on) | A secret Connect owns, `connect.web.<site>.<account>`, encrypted at rest with Connect and this worker as its consumers; see [Who keeps the sessions](#who-keeps-the-sessions) |
| A sign-in that could not be confirmed | The same secret, under a key of its own (`unconfirmed`), so it goes with the account. A web-sessions from before it existed reads the session beside it as ever, and no session where there is none |
| A visitor's session (a site's signed-out cookies, nobody's account) | iii's `secrets` worker, `web-sessions.<site>._guest`, encrypted at rest with this worker as its consumer, written by compare-and-set |
| Each site's description and owner, and which account each vault login signs in | iii's `secrets` worker, `web-sessions-sites.<site>` and `web-sessions-logins.<digest>`, encrypted at rest with this worker as its consumer, written by compare-and-set; never in `state`. Any worker can still rewrite them (see [Whom it trusts](#whom-it-trusts)) |
| Checks an account missed and tries after a sign-out: site id, account name, times and a count | iii's `state` worker, scope `web-sessions.missed`, beside the account's record so that an older web-sessions still reads and replaces that. Deleted with the account, and by the hourly job once a check finished. An older web-sessions leaves it where it is, and it counts for nothing after that version's next finished check |
| Which accounts have a sign-in kept that could not be confirmed: site id, account name, its id and when it was made | iii's `state` worker, scope `web-sessions.kept`, so that a list opens no session. Written with the sign-in itself, deleted with it or the account, and put right by the hourly job. Whether one is being checked is in memory alone |
| Accounts with their state and the references to their vault login, and each account's next turn | iii's `state` worker, scopes `web-sessions.accounts` and `web-sessions.pace`. No secret |

### Who keeps the sessions

Before recording a sign-in, this worker calls `connect::web-sessions::claim` for the waiting account. Only Connect's own start may pass its `opening_id` through. A direct start protects that account from another start's cleanup before it opens a tab. If Connect cannot confirm the account, the start fails before the browser opens. Update Connect first.

Connect owns a person's accounts and their credentials, a web session among them. An account's session is the secret `connect.web.<site>.<account>`, encrypted at rest with Connect and this worker as its consumers (any worker on the engine can still add itself; see [Whom it trusts](#whom-it-trusts)), empty as `{}`. This worker reads it by that name with `secrets::resolve` and replaces it only with `secrets::compare-and-set` against what it read. Only a sign-in's first save asks Connect where it is (`connect::web-sessions::session`, for the workers in `CONNECT_WEB_SESSION_KEEPERS`, `web-sessions` by default), and that call creates its empty secret. It does so only for an account Connect keeps, which a person makes by pressing Connect on Connect's page; a sign-in whose account went away before the first save fails that save (`AccountNotFound`, reported as `account_not_found`), the account needs its person, and its `fix` says to add it on Connect's page. Every other read, save and forget finds the secret there or treats the account as gone. So an account the person removed in Connect stays removed, even with a run in flight: Connect deletes the secret, then calls `accounts::forget`, and nothing is brought back. Connect never reads the value. It takes an account's state from `web-sessions::accounts::list` (each entry's `state`, `why`, `check_status`, `check_missed`, `looks_again`, `kept_sign_in` and `checked_at`; it says the reason in its own words and leaves `fix` unread), at start, every ten minutes and when an `on-changed` tells it a site changed; `on-changed` is only a hint, since a raise can be refused or fail.

A sign-in for an unknown site or missing account in Connect fails with `SiteUnavailable` before a tab opens. Register the site's `web_session` service with Connect first, then add the account on Connect's page. Sessions kept under this worker's own name before Connect kept them move at start: each goes into Connect's empty secret by compare-and-set, and this worker's copy is deleted only once Connect's holds one. A site Connect keeps nothing for waits for a later start.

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
- The browser lists cookies for the page and its embedded frames. Web-sessions keeps only cookies whose domain and path match the page itself. After a run, the cookies of the page it ended on are replaced and every other saved cookie is kept as it was; what a call changed is applied to what is stored by then, so calls that overlap don't undo each other. If the page moves during a run’s final read or a check without a renewal window, the tab tries twice more, 250 ms apart, on the same origin without navigating. If all three reads fail, the saved session stays unchanged and the event lists the origin under `web.unread_origins`. After sign-in and checks the tab also visits the other origins of that sign-in, its GET token endpoints and the API cookie pages it declares. An account's session is not saved from an answer that turns the account away (signed out, or a bot wall in its place), nor from a page that does: a sign-in form, the sign-in provider, or the page in `signed_in.path` without its `css`. It stays as it was before it. In a check the tab opens no further page after one like that, nor after a token endpoint or a cookie page that does not answer in place, nor after a page that does not open or cannot be looked at; the pages it left out are listed as unread, also when the check's own page had left the site's origins or could not be looked at. When a run, a call or a discovery that did not end needing a person leaves its session unsaved because of its last page, the event says so under `web.not_saved`, except for a call the site refused, which may be sent again: `why` is `turned_away`, or `not_looked_at` for a page that could not be looked at, and `origin` is that page's where the site's description names it. Any other page or answer a signed-out visitor gets looks like the account's own and is saved, so name the site's `signed_out` element where it has one.
- On a cookie page the tab reads only cookies and only on the declared origin. A visit sees the cookies scoped to its own path or above: `/api/config` sees `/` and `/api` and misses `/api/sso`. When the missed cookie is the one a renewal needs, the login form stays once the app's token expires and the check reports `signed_out`. So name an address beside the login's own calls, such as `/api/sso/status`, and its `login_field` where it has one. Each cookie is saved and restored with its own path, domain, flags and end. After sign-in an unread cookie page gets one more paced visit. If it still cannot be read, the account stays connected and no previous login cookies for that host are carried into the new sign-in. A sign-in is saved only after reading the app itself. If the tab moves during capture, web-sessions waits for the app and tries its home page up to twice more within any remaining visit limit. A check with both a login selector and a header from storage requires the same stable snapshot before a member read can be retried. The wide event lists unread origins under `web.unread_origins` and each cookie page's host and count under `web.cookie_counts`, including zero. `web.login_cookies` lists the cookies held for those hosts: host, name, path and `ends` (a time, or `session` for one without an end), never a value. Only words known from login cookies or from the site's own description are written; any other part of a name or path is `…`, since a site can put a name, a number or a token there. `web.login_held` is what the pages with a `login_field` said after a sign-in, and is missing when none could tell. A successful sign-in or check reports the first known credential expiry as `web.fresh_until`. Keep-alive lists the known times by site and account under `web.fresh_until_by_account`.

## Who may act on a site

A site id is its worker's own name, as a service worker is named for its service, so nobody registers a site id that isn't theirs. A worker serving several sites (one per store) has each pinned to it by whoever runs the engine, with `WEB_SESSIONS_SITE_OWNERS` (JSON by site id, such as `{"shop-de": "shop"}`), which also moves a site to a worker renamed. The owner is the name the engine gives the caller, read from the invocation and never from the payload, and two registrations at the same moment are decided by compare-and-set. Every call about a site must come from its owner, except the account functions (`accounts::sign-in`, `can-sign-in`, `continue`, `check`, `discard`, `forget`, `list`, `discover`, `discoveries::get`), which the workers in `WEB_SESSIONS_MANAGERS` (comma-separated, `connect` by default) may call too, as a person manages accounts on Connect's page. A call that names no worker may do nothing. `accounts::on-changed` refuses every caller but web-sessions, so nobody can fake an account's state to Connect; observe its successful calls. Agents may call none of it: `agent-guard` denies `web-sessions::*` by default.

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
- **What an approval binds.** A run's approval is held to its steps, account and words by the kit; a non-GET `web-sessions::json` write is held by `approvedJson` to the request it was built for. Neither can see the person's decision itself: that is person-approval's, in the service worker's handler.
- **The sign-in page is trusted.** The form the description names is checked when the login is typed. A `formaction` on its button, an action a script changes after the check, or a page a user wrote on the same host is not.
- **Pages go through the stock `browser`.** A tab's own requests leave by that worker's egress policy, or through the account's route's proxy. Only this worker's HTTP calls go through the address guard here. A route's tab does not carry WebRTC UDP, which Chromium sends direct; the browser's own README says so.

## What it cannot do yet

- **Another machine or a hosted browser** (`runs_on: device | hosted`): the stock browser drives only a browser on its own machine. A hosted one needs the remote engine proposed in this repository's [upstream notes](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md).
- **Attaching a file** (an upload from a stock `storage` reference to a file input): no step does it. A service worker whose function needs one refuses it with its own failure, saying the site's pages take a file that web-sessions cannot give them yet.
- **Typing a password by reference**: the password crosses the engine once, in the `browser::act` call that types it. A `browser` change that types a secret by reference would close that.

## Permissions

Agents call service workers, not this worker. `agent-guard` denies `web-sessions::*` by default, and `iii-permissions.yaml` records the same: every function is denied to agents, the event and the settings hook included. `routes::for-host` is reserved for the `browser` worker, `routes::list` for `apps`.

## Observability

Each invocation is one wide event, with the site, the account, the intent, the number of steps and results, the status of a JSON call, and the failure's tag. It never holds a value read from a page. Hand-over events contain only the id, final state and sanitized bridge outcome; cookie and bearer values stay out of events and traces.
