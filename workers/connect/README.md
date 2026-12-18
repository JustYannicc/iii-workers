# connect

Connects accounts of outside services, keeps them working, and sends requests as them. A person opens **Accounts** in iii's console, clicks **Connect**, signs in at the service and comes back, or picks where an API key is kept in the secret store; no token or key is typed or pasted anywhere, and none leaves this worker unless whoever runs the engine lets a stock worker read one (see `CONNECT_DELIVER_TO`). Each account has a name, so one service can have several (`personal`, `work`), and the service's functions take the name as their `account` argument.

**Any worker brings its own service.** Connect names no service, suite or provider in its code. A worker that starts on the engine and calls `connect::services::register` with its description is on the Accounts page at once, with its **Connect** button or its key form, with no change to connect and no restart of it; when that worker stops, its service is no longer offered, and its accounts stay. `suites.google` in the service kit (`connect/service`) is a helper Google's service workers use to build their own description; connect itself never reads it.

Services that share a sign-in form a **suite**: one Google account serves Gmail, Drive and every other Google service a person turns on for it. A service on its own is a suite of one.

It is written with Effect and evlog through [`iii-effect`](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect). Each service is a small worker of its own, started with `pnpm new-service` (see [Adding a service](#adding-a-service)): [`todoist`](https://github.com/JustYannicc/iii-workers/tree/main/workers/todoist) signs in by itself, [`gmail`](https://github.com/JustYannicc/iii-workers/tree/main/workers/gmail) and [`google-drive`](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-drive) share the Google suite, and [`sample-service`](https://github.com/JustYannicc/iii-workers/tree/main/workers/sample-service), the template, takes an API key.

## Install

```sh
iii call compose::add worker=connect
```

## Quickstart

With a service worker running beside it, such as `todoist`:

```sh
iii call connect::services::list
# { "services": [ { "id": "todoist", "name": "Todoist", "suite": "todoist", "takes": "sign_in",
#   "accounts": [], "sign_in_url": "<public_url>/connect#todoist" } ] }

iii call connect::accounts::sign-in service=todoist account=work
# { "service": "todoist", "account": "work", "url": "<public_url>/connect/start?service=todoist&account=work" }
```

A person opens the `url`; `connect::accounts::list` then shows the account as `connected`.

## Configuration

| Setting | Default | What it changes |
| --- | --- | --- |
| `public_url` | the http worker's address | Where sign-in links point and where services send people back |
| `most_answer_megabytes` | `10` | The largest answer handed on. Every answer travels through the engine as one message; a larger one fails with `AnswerTooLarge` |
| `app_name` | `Signalbox` | The name on a service's consent page when the worker registers itself there |
| `check_every_hours` | `24` | How often each account is checked against its service |
| `renew_ahead_seconds` | `120` | How long before a token runs out it is renewed |
| `renew_again_seconds` | `10` | After a service could not be reached to renew, how long calls for that account fail at once before it is asked again |
| `sign_in_minutes` | `10` | How long a person has to finish a sign-in |

They are changed in iii while the worker runs, for example `pnpm call configuration::set '{"id":"connect","value":{"public_url":"https://engine.example.com"}}'`. A change is picked up without a restart. At start the worker serves nothing until it has read its stored settings once, or for ten seconds if the engine does not answer: a sign-in link built from the default `public_url` would point at the wrong machine.

Eight choices are not settings, because any worker on the engine can write a settings entry: only whoever runs the engine makes them, in the environment the server definition gives the worker (the compose file's `environment`).

| Variable | Unset | What it decides |
| --- | --- | --- |
| `CONNECT_SERVICE_OWNERS` | every service id stays with the first worker that registered it | JSON: for each service id, the worker it belongs to instead, such as `{"todoist": "todoist-2"}` for a worker renamed |
| `CONNECT_DELIVER_TO` | nothing is handed to anyone | JSON: for each service id, the stock workers its credential may be handed to by reference, such as `{"slack": ["slack"]}` |
| `CONNECT_ALLOW_LOGINS` | nobody can allow a delivery | The Tailscale logins that may allow one, separated by spaces or commas |
| `CONNECT_HTTP_WORKER` | `http` | The worker connect's pages answer through, by the engine's name for it; a page called by any other worker answers nothing |
| `CONNECT_HTTP_ADDRESS` | `http://127.0.0.1:3111` | Where that worker listens on the engine's own machine: loopback, which iii's web worker must not be able to fetch while deliveries are on; a value that is not an address, or not loopback, keeps deliveries off |
| `CONNECT_OWNER_READS` | none | The key services whose own worker may read their key itself (`auth.read_by: "owner"`), by service id, separated by spaces or commas. A service declaring it that is not listed is refused at registration |
| `CONNECT_AMAZON_API_URL` | Amazon's own, `https://api.<domain>` | For a proof against a stand-in of Amazon's device API on the engine's own machine: its address, taken only as plain HTTP to `127.0.0.1` or `localhost`, and anything else ignored. Only while it is set may an `amazon_device` description list stores on this machine; otherwise its stores are HTTPS host names |
| `CONNECT_WEB_SESSION_KEEPERS` | `web-sessions` | The workers that keep web accounts' sessions: they may ask where one is kept, and connect reads their list of accounts. Separated by spaces or commas |

## What a person does

1. Opens **Accounts** in iii's console. Connect adds that page while it runs, the way the console's own workers add theirs. It lists every service a running worker offers, by the sign-in it shares, with each account, who it is at the service, and whether it is connected or needs a sign-in.
2. Clicks **Connect Google**, **Reconnect** beside an account, **Turn on Drive**, or **Add another account** and a name. The sign-in opens in a new tab, on connect's own page at `<public_url>/connect`.
3. Signs in at the service and agrees. The service sends the browser back, and the page says the account is connected and which services are on. A service whose access the person did not grant stays off, and the page says so. Closing that tab leaves the person on **Accounts**, which has already read the account again: connect raises `connect::accounts::on-changed`, and the page reads again on it.

Each service a running worker offers is in one of these states on the page, each saying what to do next: **not connected** (a **Connect** button), **needs an app** (the instance has no OAuth app for it yet: the redirect address to register and the form for its client ID and secret), **needs a key** (one field and one button: connect keeps the key in the secret store, checks it with the service and connects it, `connect::accounts::link-new-key`), **connected**, and **needs sign-in** (with why, and **Reconnect**). With nothing offered, the page says to start a worker that registers a service.

The console never sees a token: it reads the lists (services, accounts, and which suites need an app) and asks `connect::accounts::sign-in` for a link. A service that takes an API key, or asks for the account's own site, opens its part of the sign-in page, which asks for the key's reference or the site. `<public_url>/connect` is where every sign-in happens and comes back to; it lists the same services and works on its own, for a browser that has no console.

An account that lacks a service of its suite shows **Turn on Drive**: one click, and the service asks only for what Drive adds. For a service that takes an API key, the person names where the key is kept (`secret://NOTES_KEY`) and presses **Link Notes key**; connect checks the key with the service before it keeps the account.

An agent hands over a link from what it can read: the `sign_in_url` of a service in `connect::services::list`, or of a failure such as `SignInRequired`. `connect::accounts::sign-in`, which makes a link for a named account and site, is for service workers and the console, and the guard's default denies it to agents: a link it makes may name a site of the caller's choosing. The link holds no secret and does not expire.

Beside **Reconnect**, each account's menu makes it the default, renames it, sets its labels (shown beside its name) or removes it, after the page asks to be sure. **Bring in an account**, under a suite whose OAuth app the instance was given, brings in an account another product signed in (see Bringing in accounts signed in elsewhere). These are connect functions only the Accounts page may call: no other worker, agent or `iii call` reaches them. When something the page asked does not go through, it says a sentence of its own: by the id of the phrase connect's failure carries, for the phrases the page's calls can fail with, naming only the suite on its own row; by the failure's kind, for the few without a phrase; else a generic one. It never shows or keeps anything that travelled with a failure (its reason, its fields, its phrase's arguments), which can echo what the call carried. A pasted key is taken from what the page holds when it is sent, as a client secret is, so a key that did not connect is pasted again to try once more, and the page says so. While iii's console has lost its own connection to the engine, the page sends nothing it was given (a client secret, a key, an input, an import's reference) and says so at once: the console's client holds a call made then and sends it once it is back, long after the page gave up on it. What was pasted stays in place, so pressing again once the console is back is enough.

Two rules keep names honest, per suite. Signing in again under an existing name must be the same person at the service, so `work` cannot quietly become someone else. And one person cannot be connected under two names: a browser still signed in to the first account would otherwise connect it again as the second. Both are refused with a sentence that says to sign out at the service first.

## Functions

| Function | For |
| --- | --- |
| `connect::services::list` | The services an account can be connected for, with their suite and whether they take a sign-in or a key |
| `connect::accounts::list` | Accounts with their state, services and labels, never their tokens |
| `connect::accounts::sign-in` | The link a person opens to connect, reconnect, or turn a service on; for service workers and the console, denied to agents |
| `connect::accounts::get` | Which account a call would use, with its labels and state, without calling the service |
| `connect::accounts::import`, `connect::accounts::import-check` | Bring in an account signed in elsewhere, by its exported refresh token's reference: `import` is the Accounts page's alone (**Bring in an account**); `import-check` is its dry run, which changes nothing and is denied to agents |
| `connect::accounts::link` | The Accounts page's alone: connect an account of a key service, from a key given to connect alone |
| `connect::accounts::check`, `connect::accounts::check-all` | Ask the service whether a sign-in or key still works; `check-all` is connect's own schedule, denied to agents |
| `connect::accounts::device` | For an Amazon device sign-in: the device it registered as (`customer_id`, `device_type`, `device_serial_number`), which an Audible download's voucher is sealed for. Never a token or key. Refuses every caller but the worker that registered the service (`NotOwner`); denied to agents in connect's permissions and agent-guard's defaults, and its payloads stay out of traces like every function of connect's |
| `connect::accounts::report` | A service's own worker says whether one of its accounts works, for a key only it can test (`auth.checked_by: "worker"`): not ok sets the account to needs a sign-in, which the page shows in connect's words, ok sets it connected. Refuses every caller but the worker that registered the service (`NotOwner`) |
| `connect::accounts::set-default`, `connect::accounts::rename`, `connect::accounts::remove`, `connect::accounts::label` | The Accounts page's alone: choose the default account, give one another name, forget one, put labels on one. agent-guard denies the first three to agents unless a rule allows them: they are a person's choices |
| `connect::accounts::on-changed` | Event: connected, needs a person, removed. Private: only connect calls it, others observe it |
| `connect::request` | One HTTP request to a service's API as an account; for an Amazon device sign-in, `site` picks one of the description's stores |
| `connect::services::register` | A service worker declaring its service. Its id belongs to one worker for good (see Who owns a service); another worker's registration is refused |
| `connect::services::remove` | For whoever runs the engine: forget the description of a service no worker serves. Its owner and accounts stay; what it delivered is taken back |
| `auth::get_token` | iii's credential slot, for stock workers that ask it for a sign-in: an account's current token or key, only to the worker a person allowed that account to on the Accounts page; `null` to anyone else. Never for agents. See [iii's credential slot](#iiis-credential-slot) |
| `connect::web-sessions::session` | For the workers in `CONNECT_WEB_SESSION_KEEPERS` only: where a web account's session is kept. Refuses any other caller (`NotAKeeper`), a site no `web_session` service uses (`UnknownService`) and an account connect does not keep (`AccountNotFound`) |
| `connect::clients::list`, `connect::clients::set` | Which suites need an OAuth app, and giving one: `set` is the Accounts page's alone |
| `connect::accounts::web-can-sign-in`, `connect::accounts::web-sign-in`, `connect::accounts::web-continue` | The Connections page's alone (`callers: "app"`, denied to agents): whether a web account's sign-in can start now and why not, in connect's words; starting it in iii's Browser panel, which answers the Browser app's session for the page to open; and Continue on the row. Refuse a service that is not a `web_session` one (`SignInFailed`) |

`connect::pages::*` are the pages under `/connect`, served through iii's `http` worker (`/connect/marker` answers a random value made at start, by which connect recognises the http worker serving it), `connect::tokens::on-store-changed` is how the token store tells connect that a secret changed, and an internal function hands the console the Accounts page's files.

**Only what can be used is offered.** `connect::services::list`, the Accounts page and the sign-in page list a service while a worker serves it: its owner runs, or, while nobody owns it yet, a worker named for it runs (see Who owns a service) or it has accounts. A description no worker serves any more (a test run's, an old worker's) stays stored and is offered to nobody; whoever runs the engine removes it with `iii call connect::services::remove --json '{"service":"<id>"}'`, and its accounts stay. When the engine cannot say which workers run, every service is listed and connect logs why.

**Who owns a service.** A service id belongs to one worker, by the name the engine knows it by, and stays its: another worker's registration is refused whether the owner runs or not, and so is one that names no worker. An id connect has never seen goes to the first worker that registers it; a registration the engine names no worker for is refused. Of two workers registering a new id at the same moment, the first to write its owner wins and the other is refused. One connect already describes but nobody owns (registered before connect kept owners, or whose pin was taken away) goes only to a worker named for it, as a service worker is named for its service: named exactly like the id, or the id is the worker's name, a dash and more, as `luma` registers `luma-feed` and `google-contacts` registers `google-contacts-directory`. Any other worker needs a pin. Once accounts have turned such an id on, or its suite has accounts, only a worker named exactly like it may take it, since a shorter name that merely begins it (`google` for `google-drive`) could otherwise take the accounts' service while the real worker is stopped; a worker named otherwise needs a pin. An id an account has turned on counts as seen even after its description is removed, and `connect::services::remove` keeps the description of an id with no stored owner whose suite has accounts until its worker has registered it; a pin does not count, since it keeps nothing once taken away. Such an id is offered while a worker named for it runs, or while it has accounts. Where one worker's name begins another's (`jira` and `jira-service-management`), the shorter one counts as named for the longer one's ids that have no accounts yet, so it can take such an id first when the longer one is not running; a pin moves it back. `connect::services::remove` forgets a description, never its owner, so removing a service and registering it again from elsewhere does not work either. A worker started under another name (from `pnpm dev` to Compose, say) gets its service back only when whoever runs the engine names it in `CONNECT_SERVICE_OWNERS`, the worker's environment, which no worker can write (connect's records are another matter; see Trust): JSON by service id, such as `{"todoist": "todoist-2"}`; the pin stays for as long as the worker runs under that name, and once the pinned worker has registered, taking the pin away gives the id to a worker named for it (named exactly like it, when accounts use it). An account's token goes only to the address and token endpoint it was connected for; when a service's description names another, its accounts need a sign-in, and the sign-in page shows the new address and asks before going there. Owning an id does not stop a worker registering a new id in the same suite, so a person turning a service on for an account should know the worker it comes from.

**A name is not an identity.** The owner is a name, and the engine gives a name to whatever connects under it: it runs one worker per name, so nobody can take a name while its worker runs, but once that worker has stopped, any new worker can start under the same name and is its owner to connect. Owners are therefore exactly as strong as the engine's worker port: on an engine anyone can reach, they stop mistakes and nothing more; on one only trusted workers reach, they keep those workers from taking each other's services. That stays so until the port knows who is calling. Keepers of web sessions are names too: whoever can start a worker named like one in `CONNECT_WEB_SESSION_KEEPERS` while it is stopped is that keeper, reads every web account's session and says which accounts are connected. Measured on iii 0.27.1: a second process starting under a running worker's name is refused (`WORKER_NAMESPACE_CONFLICT`), and a second worker registering a function id another worker serves is not refused, but the engine keeps the first: calls reach it, and the list of functions names only it.

**Which account a call means.** Accounts belong to a suite: a call to `gmail::…` with `account: "work"` uses the Google account `work`. The account functions take the suite (`google`) or any of its services (`gmail`). Without a name a call uses the suite's default, which is the first account connected until `connect::accounts::set-default` chooses another. If the default is removed, nothing is promoted: a suite with one account left uses it, and one with several fails with `AccountNotFound`, which lists the names. A call for a service the account has not turned on fails with `SignInRequired`, whose link turns it on.

**Names.** An account answers with `named`: whether the person chose its name, by signing it in, linking its key or bringing it in under a name they gave, by changing the name connect's own page suggested, or by renaming it. A name connect gave (`main`, or one taken from whom the service says a key is) is not chosen, and the Accounts page does not show it as a name. Once chosen, a name stays chosen through every sign-in again; an account kept before connect said so answers `false`.

**Labels.** `connect::accounts::label` puts words such as `personal` or `work` on an account, the same across services, for rules that treat accounts alike wherever they are. `connect::request` answers with the labels of the account it used; `connect::accounts::get` gives them before a call, which is when a rule decides.

## Run

```sh
pnpm --filter connect build:ui      # the console page, once and after changing ui/
pnpm --filter connect dev
pnpm --filter todoist dev          # a service to connect
pnpm call connect::services::list
```

It needs iii's `state`, `secrets`, `http` and `cron` workers on the engine, and iii's console (`ade`) for the Accounts page; without the console the sign-in page still works.

`public_url` must be the address **a person's browser** reaches the engine's http worker at, because the service sends the browser back to `<public_url>/connect/callback`. The service never calls that address itself, so it may be private: a hostname on a VPN works when it has HTTPS. Left empty, it is the http worker's own address (`http://127.0.0.1:3111`), which only works in a browser on the engine's machine, and the page says so. Most services accept a callback only over HTTPS, or on `localhost` and `127.0.0.1`.

## Every route goes through this page

A person connects everything on `/connect`, whatever carries the service underneath:

- **A worker of ours** builds its functions on `connect::request`, as above.
- **A stock iii worker** (`slack`, `github`, `email`, `database`, forked where it must take a reference) keeps its own functions and reads its credential from its settings by reference. The service's description proposes `deliver: { worker: "slack", secret: "SLACK_USER_TOKEN" }`, or `"SLACK_{ACCOUNT}_USER_TOKEN"` for one secret per account of the suite (the account's name in capitals, `-` as `_`: `SLACK_WORK_USER_TOKEN`). The person signs in or links the key here as for any service. A description only proposes; nothing is handed over until the person allows it:
  - **Asked on this page.** **Review** shows whose sign-in goes where: the suite, the account and who it is, the worker, the secret's name, and which settings entries already read that name. **Allow** is a POST carrying a one-time token bound to exactly that question, taken only with an `Origin` that is exactly connect's public address: fetch metadata alone is not enough. Every form of connect's own pages that changes something is such a POST (`/connect/start`, `/connect/link`), and every sign-in starts from one (OAuth, MCP, a code, Amazon, AWS); a link is a GET, and is shown a page whose button posts it. A posted form is read only when it says its length, no longer than connect's forms. `public_url` must be set to the address people reach: the http worker's own status is only a fallback, and an Origin is checked against it. A link or a reload asks again; a used, expired or forged answer, or one for a question the service no longer matches, allows nothing.
  - **Only by a person the operator named.** The page, its question and its answer need a Tailscale login listed in `CONNECT_ALLOW_LOGINS`: `tailscale serve` sets `Tailscale-User-Login` for the published page from the calling device and strips one a caller sent, so nothing that comes in over the tailnet through it can forge it (see below for what reaches the http worker otherwise). Each question is bound to the login it was shown to; three at most are kept per delivery and fifty in all.
  - **Only to a reader allowed for that service.** `CONNECT_DELIVER_TO` lists, per service, the workers it may hand its credential to.
  - **Only into a name nobody else uses.** A name connect keeps for itself, a linked key, an OAuth app's secret, an import, a secret someone else made, or a name another worker's settings already read (where a service could plant a value) is refused. A name the reader's own settings read (its entry, `<worker>` or `default-<worker>`) is shown and allowed with it. Connect writes only over what it wrote last.
  - **Taken back when anything changes.** When the proposal, the suite or the readers allowed no longer match, or the account is removed (at once, as part of removing it), or another worker's settings start reading the name, connect deletes the secret it made and forgets the delivery.

  From then on connect keeps the secret holding the account's current token or key, readable by that worker and by connect, renewed ahead of time (fifteen minutes, or half the token's life when shorter) because the stock worker reads it without asking connect.

  This holds a description to what a person allowed, and the allow to a person the operator named on their own device, as far as the engine lets it. The pages are functions the http worker runs for a browser; called by anything else, the caller would set every header itself, so every `connect::pages::*` answers only when the engine says the http worker (`CONNECT_HTTP_WORKER`, `http` when unset) called it, and refuses a call the engine names no caller for, and agents are denied them in connect's permissions and agent-guard's defaults. That is a name, not an identity: a worker that connects under the name `http` while the stock http worker is down passes the check.

  **Connect's pages need the http worker on loopback, behind a front that sets the login.** `tailscale serve` vouches for `Tailscale-User-Login` only for requests that come through it. Stock `http` listens on every address unless told otherwise, so on such a machine any device that reaches it can call connect's pages on the http worker's own port, with a login of its choosing. Connect checks by asking itself, at start, every ten minutes and on every delivery page that someone allowed on it opens: it asks each of this machine's own addresses on the http worker's port for `/connect/marker`, and counts an address as the http worker only when its own marker comes back, so a TLS front on the same port (as `tailscale serve` is), another service, or a redirect does not count; an address that gives no answer in time is not believed closed, and deliveries stay off (`self_fetch_unknown`). When the http worker answers at one of those addresses besides loopback (or `CONNECT_HTTP_ADDRESS` names one), both delivery pages refuse with `http_exposed`, and the Accounts page says so, deliveries or not. Bind the http worker to `127.0.0.1`. Loopback is enough only where tailnet traffic reaches the machine's own addresses: with Tailscale's userspace networking (common in containers), tailscaled hands a tailnet connection to the machine's Tailscale address to `127.0.0.1` on the same port, so any device the tailnet lets through reaches the http worker around `tailscale serve`, and connect cannot see it. There, keep the http worker's port out of the tailnet's reach with its access rules, or run Tailscale with kernel networking.

  **A request the engine itself sends to its own http worker carries whatever headers its sender chose,** the login included. So any worker on the engine, and any agent that can make the engine fetch the engine's own address, can show the delivery page and answer it as a person. Stock `web` allows loopback unless told otherwise, so connect does not rest on that setting: while deliveries are allowed, it asks `web::fetch` for the http worker's own address (`CONNECT_HTTP_ADDRESS`) and for `public_url` when connect's marker comes back through it (under its path, as connect's links are), not following redirects. Unless web's address guard refuses each, both delivery pages refuse: with `self_fetch` when one was answered, and with `self_fetch_unknown` when connect cannot tell (`CONNECT_HTTP_ADDRESS` is not an address or its marker does not come back from there, a fetch failed some other way, the check itself failed); the Accounts page says why. Requests that arrive while a check runs share it. Set web's `allow_loopback` to `false`. That closes the stock `web` fetcher and nothing else: `browser` fetches pages too, with its own `allow_loopback` (off unless set) that any worker can change through `configuration::set`; an `mcp-client` server entry is a request to an address of its choosing with headers of its choosing; connect checks neither. A worker that can change web's setting can open the gap between two checks, and a worker on the engine's machine can still send the request itself, or make itself a reader of a secret, and stays as trusted as the user running the engine. What would close it is a check only a person's own device can pass on **Allow**, such as a passkey with user verification; connect has none yet.

  **What leaves connect.** With `CONNECT_DELIVER_TO` unset, nothing does. With it set, and a person's Allow, a copy of the account's token, with all the scopes the account was granted, sits in the named worker's secret. What that worker's functions then do with it is outside connect, and agents can call those functions unless the guard denies them. Connect checks the copy every ten minutes and renews it before it runs out, with no person involved, for as long as the delivery stands.

  The stock worker's setting holds the reference once and never changes. The account delivered is `deliver.account`, else the suite's default; with `{ACCOUNT}`, each account the person allows.

- **An MCP server** that iii's `mcp-client` worker connects to says `auth: { type: "mcp", server: "linear-me" }`. The server is the `mcp-client` entry, named `<service>-<account>` within `mcp-client`'s own limit: 1 to 24 lowercase letters, digits and dashes. Its **Connect** button starts `mcp-client::login::start` and sends the browser to the server's sign-in: only when `mcp-client` itself serves that function (listed once, served by a connected worker of that name), and only to an https address at the server's own origin (`api.base_url`) or one its description names in `auth.sign_in_origins` (bare origins such as `https://auth.example.com`). mcp-client keeps the session; the page shows its state from `mcp-client::servers::list`. Stock mcp-client sends the browser back to `http://127.0.0.1:<port>/mcp-client/oauth/callback` and finishes the sign-in there itself. `<public_url>/connect/mcp/callback`, which hands the address to `mcp-client::login::complete`, is for an mcp-client that takes its redirect as a setting; none does yet. `connect::request` refuses an MCP service: its tools are mcp-client's.
- **A site used through its own pages**, for a service with no API for a person's account, says `auth: { type: "web_session", site: "network" }`, the site's id in the `web-sessions` worker, which is its worker's name there. The service is that id, or in the suite of that id, and a site's services are registered only by the site's own worker (named like the site, as web-sessions names it, or the worker `CONNECT_SERVICE_OWNERS` names for the site's id), so no other worker takes a site's suite or adds a service to its accounts. A suite is used through a site's own pages or not at all: a `web_session` service is refused in a suite whose services sign in another way, and any other service in a site's suite, the service's own earlier description included, so a service cannot change kind under its id; `connect::services::remove` forgets the old description first. web-sessions keeps the session and acts on the pages; connect keeps the account like any other, with its name, labels, default and suite, and never sees a session, a cookie or a password.
  - **What connect believes is web-sessions' list.** Connect reads `web-sessions::accounts::list`, only when one of the workers in `CONNECT_WEB_SESSION_KEEPERS` serves it (by the engine's name for that worker): at start (five seconds after, with only this and the readers below: the rest of the scheduled check waits for its first ten-minute run), with every scheduled check (every ten minutes), and whenever `web-sessions::accounts::on-changed` runs. An event only says which site to read again, and only an activation of connect's own observer (its id made at start; the engine lets nobody but the worker serving that event send an activation of it) starts a read; what an event carries is not believed, so a lost event is made up for at the next read and a forged one costs a read. Reads started by events run one at a time per site: events during one ask for one more, so a burst of them reads the list twice. Events are best effort; the list is the truth. Until web-sessions has registered its event, the engine does not answer connect's observer of it; connect waits for that apart from everything else, so its pages and scheduled checks run without web-sessions. Connect's observer is registered again when connect reconnects to the engine (measured on iii 0.27.1: reads on events resumed within seconds of an engine restart); an event raised while the engine was down is lost, and the next scheduled read makes up for it.
  - **The list only updates accounts connect keeps.** A web account is made in one place: when a person presses **Connect** on connect's own page (a link only shows that page, so it never leaves an account behind), where it waits for its sign-in; one whose sign-in web-sessions could not start is taken back. Nothing the list, an event or web-sessions' request for a session says makes one, so an account that was removed stays removed. It becomes the suite's default on its first sign-in, when none is chosen. A connected account the list no longer names (forgotten in web-sessions, or its record lost there) needs a sign-in again, as signed out. A state older than web-sessions' own last time for the account is left (connect compares web-sessions' times only with each other), and each change is a compare-and-set against what was read, announced only by the write that made it.
  - **States.** Connected, announced when it was not, and only once a keeper has asked where the account's session is kept, which web-sessions does when a sign-in first saves one: until then no listing connects the account, so a list saying connected about an account made again, or one made up, connects nothing; needing a person (signed out, a second step, a captcha), with web-sessions' own sentence when it sends one (`fix`), else the reason in words, announced when it was connected; signing in changes nothing; a payment to confirm concerns one order, not the account, and is never shown so.
  - **Each account is its own person.** web-sessions reads no one off a site, so connect does not tell two web accounts apart by who they are.
  - **The session is connect's.** web-sessions asks `connect::web-sessions::session` where it is kept and gets `secret://connect.web.<site>.<account>`, a secret in iii's `secrets` worker created as `{}` (no session yet; iii's secrets worker refuses an empty value) on first use, only for an account connect keeps (`AccountNotFound` otherwise). Only a worker in `CONNECT_WEB_SESSION_KEEPERS` may ask, by the engine's name for the caller. The secret is readable by connect and those workers (`web-sessions` when unset), and by no other worker through connect. web-sessions reads and replaces it itself with `secrets::resolve` and `secrets::compare-and-set`, so a session never passes through a function of connect's. Making an account deletes a secret of its name left behind.
  - **Who reads a session.** Connect sets every web session's readers to exactly itself and the workers `CONNECT_WEB_SESSION_KEEPERS` names now, with `secrets::access`: at start and with every scheduled check (every ten minutes) for all of them, and for one session whenever a keeper asks where it is kept. So a change to the list holds from connect's next start, with no account removed, and a reader another worker added is taken off again. A session whose account is gone (a removal whose delete failed) keeps the readers it had until connecting the name again deletes it. Connect never looks at a session's value: one another worker writes under the name is handed to web-sessions as it is, since iii's `secrets` worker checks no caller of `secrets::set` either. It does not stop a worker adding itself in between: iii's `secrets` worker checks no caller of `secrets::access`, so any worker on the engine can make itself a reader of any secret and read it until the next reset (see Trust, and the [upstream entry](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md#secrets-check-the-caller-on-access-set-delete-and-import)). Measured on iii 0.27.1: `secrets::access` replaces a secret's readers with the list it is given, and refuses a name nothing is stored under (`SECRET_NOT_FOUND`).
  - **Removing an account** deletes its session first. When the session cannot be deleted, the removal fails (`ServiceUnavailable`) and the account stays, needing a sign-in with the reason that it could not be removed (web-sessions' list connects it again only after a new sign-in), so a session never outlives its account to come back with its name. Then the record goes, and the session is deleted once more, in case a sign-in saving just then made it again; a request for the session that finds the account gone after writing deletes what it wrote. Only a delete that fails then leaves a session behind, and connecting the name again deletes it before the sign-in starts. Then web-sessions forgets the account, told only through a keeper serving `web-sessions::accounts::forget`, so the account's name goes to no other worker.
  - **Signing in.** On the Connections page, **Connect** and **Reconnect** open no browser tab: they call `connect::accounts::web-sign-in`, which keeps the account waiting and starts `web-sessions::accounts::sign-in`, only when a keeper serves it (else the row says the worker that keeps web sessions is not running, and no account is made). The private tab it opens in iii's Browser app opens as a panel beside the page, and the row waits with **Continue**, which presses the tab's own Continue (`connect::accounts::web-continue`); the account turns connected when the person has signed in there. Before anyone presses anything, the row asks `connect::accounts::web-can-sign-in` and, when a sign-in cannot start (no keeper, the site not described, its route down, iii's browser not answering), says why in connect's words and offers no sign-in. web-sessions' own sentences (its `how` and `reason`) are never read: connect decodes only its codes. `/connect/start` still starts the same sign-in for a link opened outside the console: a link signs a connected account in again only after that page's own button, since that replaces its session; a new account, or one that needs a sign-in, is one click. A web account keeps its name (web-sessions keeps the session under it). An account whose name connect cannot hold (connect's names are lowercase letters, digits and dashes, 32 at most) stays web-sessions' alone. `connect::request` refuses such a service, and nothing is checked or renewed by connect: web-sessions does both.
- **No click at all.** A key already in the person's vault needs no form: **Pick it from your vault** sends them to the secrets layer's pick page (`vault::pick::offer`), shown only while something on the engine serves that function, and only to a page on the engine's own address, and once they allow an item for this service, the account is connected with it. This waits on a way for the pick to tell connect which service and address the item was allowed for: `connect::accounts::link` sends only keys connect kept for that service (see below). Where the secrets layer is not there yet, the page says so and the form remains.

What works today, and what waits:

| Route | Today | Waits on |
| --- | --- | --- |
| A worker of ours | Works, proven on an engine. | Nothing. |
| A stock worker (`deliver`) | Once a person allows it on the page, connect keeps `secret://NAME` current and readable by the worker. Tested on stand-ins, not yet with a stock worker running. An Allow can be forged from the engine's own machine (see above). | A stock worker whose setting takes `secret://NAME` and re-reads it when it changes; forks where it does not. A check on **Allow** that only a person's own device can pass, such as a passkey with user verification. |
| An MCP server | The page starts `mcp-client::login::start` and shows each entry's state. Tested on stand-ins, not against a running `mcp-client`. The entry has to exist in mcp-client's settings and be approved (`mcp-client::servers::approve`) first, by hand today; the sign-in then ends on mcp-client's own page, in a browser on the engine's own machine. | An `mcp-client` that takes its redirect as a setting, so the sign-in comes back to this page from any device; and adding and removing an account's entry from this page. |
| From the vault | The page offers it and falls back to the form. | The secrets layer's `vault::pick::offer`, which does not exist yet. |

## iii's credential slot

Some of iii's own workers ask a function no stock worker serves, `auth::get_token`, for a sign-in. Connect serves it, under that id (the one function it registers outside `connect::`), so those workers use an account connected here without a key in their settings:

| Asks | With | Reads from the answer |
| --- | --- | --- |
| `email` | `{ provider: "email::<account>" }`, before an IMAP login or `email::send` when the account has no login of its own, 5 seconds | `username`, `password` (and, in its XOAUTH2 change, `type: "oauth"`, `username`, `access_token`, `expires_at`) |
| `tailscale` (its admin API change) | `{ provider }`, `api.auth_provider`, `tailscale` unless set | `access_token` and `expires_at`, or `api_key` |
| `provider-claude-code`, `provider-openai-codex` | `{ provider }`, their subscription's | their subscription's OAuth credential |

**Who gets an answer.** Only a worker a person allowed the account to on the Accounts page, the way a delivery is allowed (a service's description proposes `deliver: { worker, secret }`, and the person answers the page's question), by the engine's name for the caller, exactly, while what was allowed still matches. Any other caller gets `null`, the same as a provider that names nothing: another worker, an agent's session (its calls come from the harness), a caller the engine names no worker for. `iii-permissions.yaml` and agent-guard's default deny it to agents too.

**Which account.** `<anything>::<account>` names the account by its name here (`email::work`); the part before `::` may name its suite or service, and must when two allowed accounts share the name. Any other provider is a suite or service, and its default account when the person allowed several. Nothing is guessed: what could mean more than one gets `null`.

**What comes back.** For an OAuth account `{ type: "oauth", access_token, expires_at, username }`, renewed first when it runs out within fifteen minutes (or half its life, when that is shorter); for a key `{ type: "api_key", api_key, password, username }`, the key in both fields. `username` is the account's identity name. An account that needs a sign-in gets `null`; a store that does not answer, `ServiceUnavailable`. The token is in the answer only: never on the wide event (which has the caller, the provider, the account and what was answered), never in a failure, and connect keeps its function payloads out of the engine's traces.

**Prefer the reference.** Where a stock worker takes its credential by reference in its settings (`secret://NAME`, as `slack` and `github` do), the delivery itself is the route: connect keeps that secret current and the worker never asks. `auth::set_token` stays unserved: an account comes in through the Accounts page, not by a worker handing one over.

## Setting up a suite that needs an OAuth app

Some services let an app register itself (Todoist): nothing to set up. Others, Google among them, need an OAuth app that whoever runs the engine registers once. After that everyone on the engine connects with one click and never sees a client id. Until then the suite shows **Needs an app** on the Accounts page, and `connect::clients::list` lists it as `needed` with the redirect address to register.

**On the Accounts page.** The suite shows the exact redirect address to register, and a form for the app's client ID and secret (and the site, for a service whose apps are per site). The secret goes into a plain masked field. The page hands its value once to `connect::clients::keep-secret` (the page's alone, observed by nobody), which keeps it in iii's secrets worker under a name of its own, `<SUITE>_CLIENT_SECRET_<32 HEX>`, with `connect` as its only reader, and sets the app with it in the same call. It binds a fresh name to that app and where it signs in first, then stores the value under it, so the value is only ever written under a name the save has just bound; a name already bound or already held in the store is left as it is and another drawn, up to three times. A binding left without a value is inert: nothing reads through a binding no app names. The write of the app record is the commit point: a failure before it leaves the app set before exactly as it was, and an answer that cannot be read back after it still says the app is set. Connect never deletes a client secret: a replaced or abandoned one stays in the secret store until it is removed there. A blank secret, or one of the wrong type, is refused by connect itself, and no refusal holds the value. The field is a plain masked input no React state holds, blanked when the form is sent, when the tab is hidden or shown, after two minutes with nothing typed and when the form goes; a save after the page blanked an unsent secret asks for it again instead of setting the app without it. The page hands the value over in a holder the call empties, so no atom of the page keeps it, and nothing of it is shown again. Set binds it, before anything reads it, as that suite's client secret for exactly where the app signs in (its issuer and token endpoint, a site filled in), and a sign-in or renewal reads it only while that binding holds. Set refuses a reference bound to anything else, an account's key and a name connect gives keys, and takes an unbound one only under `<SUITE>_CLIENT_SECRET` or when the app set for that same place before already used it, binding it by compare-and-set. A suite's client secret kept for one address stays there: an app registered again elsewhere is given a new one. A client secret set before connect kept them is read only for an app at an address of the service's own, where it was set, and is bound there on that first use; any other is refused until it is given again. In a console without that field the page asks for the reference itself, as in step 2 below. A suite whose app registers itself (Todoist) shows none of this.

Only the Accounts page sets an app: `connect::clients::set` answers the page alone (`callers: "app"`), so no other worker, agent or `iii call` can point a sign-in at an app of its own.

The client id is kept in `state` (`connect.operator-clients`, per suite); the secret stays in the store and is read only when a token is asked for. Setting another app later leaves accounts on the old one working until they sign in again.

**Google.** In Google Cloud Console: a project; **APIs & Services → Library**, enable each API the suite's services use (Gmail API, Google Drive API); **OAuth consent screen**, user type _External_ in _Testing_ with the people who will connect added as test users, or _Internal_ for a Workspace; add the services' scopes; **Credentials → Create credentials → OAuth client ID**, type _Web application_, with the redirect address above. Google refuses a redirect that is not HTTPS unless it is `localhost`. An app in _Testing_ has its refresh tokens expire after seven days; publishing it lifts that, and Google reviews apps that ask for restricted scopes such as `gmail.readonly` and `drive.readonly`.

## Bringing in accounts signed in elsewhere

An account another product signed in comes in without a new sign-in, as long as connect uses the same OAuth app: a refresh token only works with the app it was issued to.

1. Give connect that app on the Accounts page.
2. Export the account's refresh token into the secret store under a name starting `IMPORT_`, with connect as its only reader, made for this import alone. The export is the other system's business; nothing passes through a call. Connect refuses any other name, and a secret that is an app's client secret or another account's key, since it sends the value to the token endpoint and deletes it afterwards.
3. On the Accounts page, press **Bring in an account** under the suite and give the export's reference (`secret://IMPORT_GOOGLE_WORK`), the account's name and its labels. **Check** runs the dry run, `connect::accounts::import-check` (a worker or `iii call` may run it too, since it changes nothing; the guard's default denies it to agents), which checks the service, the app, the export and the account's name and site, and says whether the import is ready, whether it replaces a connected account, and whether the service rotates its refresh tokens. It renews nothing, sends nothing to the service and shows no value.
4. Once the dry run of exactly what is typed is ready, **Bring in** calls `connect::accounts::import` with the same arguments and the app's client id. Only the Accounts page may call it (`callers: "app"`): no other worker, agent or `iii call` can bring an account in.

Connect renews the token once at the service, asks who it is, applies the same rules as a sign-in (an account keeps its person, a person has one account per suite), turns on the services of the suite whose scopes it was granted (a product marked `opt_in`, such as Google Admin, only when named or on already), keeps the account as if it had been signed in here, its labels kept when none are given, and deletes the exported copy. A service that replaces its refresh token at every renewal (Todoist, Atlassian, GitLab) invalidates the other system's copy the moment connect renews: stop the other system using it first. When an import is refused after that renewal, the new refresh token is put back under the export's name, so the import can be tried again with the same reference. If the export cannot be written, the new token goes beside it, under `<name>_RENEWED`, which the refusal names, and the export, holding a token that renewal spent, is deleted. One the exporter wrote again meanwhile holds something else and is left alone.

## Accounts that are API keys

A service whose description says `auth.type: "api_key"` is connected by linking a key, not by signing in, on the Accounts page: `connect::accounts::link` answers the page alone (`callers: "app"`), and the guard's default denies it to agents. The key lives in the secret store with connect as its only reader, as the page's field keeps it; the account keeps only the reference. Linking sends the key to the service, at the site the account names, so link takes only a key given to connect alone: a reference to a secret another worker may read, or any may, is refused before anything is read or sent. And a key goes only where it was kept for: connect records, for each key it keeps, the service it was given for, for a service at an address a person gives that address, and the origins it was approved for (the API's and the identity check's of every service it turned on), and link refuses a reference bound to another service, purpose, address or origin, one another link is still storing, and one connect has no record of, before anything is read or sent. A service registered again at a new address does not inherit a key: paste it again there. A key bound before origins were kept goes only to the origins the account holding it uses, and nowhere once no account holds it. The services one key turns on together (the same suite and worker, taking the key the same way, at no address of their own) count as one. A key the page saved under `<SERVICE>_MAIN_KEY` before connect kept keys itself is connected only for the one service that name can mean (each dash of the id one underscore, and refused when another service's id could once have been saved under it), and only for a service at an address of its own. Two links at the same moment never overwrite each other: a new account is created only if its name is free, an account linked again is replaced only while it is what the link read, and a name taken meanwhile is named again from a fresh read with the same person rules. Connect never repeats a service's own words from a key check, since they may echo the key: a refusal says what the status means (only a 401 says the key was refused), and who the service says the key is for is kept only in a form connect knows: an id of id characters, and a name that is an email or a plain name, neither holding any piece of the key (a shorter key whole) nor anything that reads as a key. A name that is not is dropped for the id; an id that is not refuses the link, saying to try once more and, if it repeats, that the service's description reads the wrong field. The same rule holds for an Amazon device's customer. No answer of connect's names where an account's key is kept (`secret` is left out), and an account no service can name gets an id that is a hash, not its reference. Connect reads the key at every request and puts it in the header or query parameter the description names, so a key changed in the store is used at once. A key the service refuses makes the account `needs_sign_in`; putting a working key in its place in the store connects the account again by itself.

Picking the key is meant to be a search of the person's secret store with a click on the entry, as a password manager's browser extension does. That picker belongs to the secret store; until it exists, the page takes the name the key is kept under.

**A key only its own worker can use.** Some keys are not sent with HTTP requests at all: a 1Password service account's token is used only by 1Password's SDK, in the service's own worker. Such a service declares, on its `api_key` auth:

- `fields`: plain fields asked beside the key, at most four (`[{ name: "vault", label: "Vault", default: "iii secrets" }]`), each label and default up to 200 characters, and never a secret: a name that reads as one (`password`, `token`, `secret`, `credential`, a `key` or `pin` part) is refused, since a secret goes in the key. The Accounts page's key form asks for them, filled with their defaults; the account keeps them (`fields` on the account) and shows them. A field left empty with no default, or a name the service does not ask for, is refused.
- `checked_by: "worker"`: no request of connect's can test the key, so it is linked untested, and the service's own worker says whether it works with `connect::accounts::report { service, account, ok, reason? }`. Not ok sets the account to needs a sign-in; ok sets it connected. Only the worker that registered the service may report, and only for a service declaring `checked_by: "worker"` that is a suite of its own (`NotOwner` otherwise), so a worker's new id in another suite never sets that suite's accounts. The person reads "<service> says it does not work." on the page and in the announcement, whatever reason is given: a worker's words may pass on its service's, and connect shows only its own.
- `read_by: "owner"`: the worker that registered the service reads the key itself, through `auth::get_token { provider: "<service>" }` (or `<service>::<account>`), which answers it `{ type: "api_key", api_key, username, fields, origin }` (`origin` the account's address, its scheme, host and port, for a connection connect cannot carry, such as a WebSocket) and every other caller `null`; an account whose site no longer fits connect's site rules answers `null` too. It reads the key as kept whatever the account's state, since its own report set that state and it needs the key to check again. This takes the key out of connect, so it holds only for a service whoever runs the engine names in `CONNECT_OWNER_READS`: a description declaring it otherwise is refused at registration. Since the first worker to register an id owns it, only the worker named exactly like the service's id (or the one `CONNECT_SERVICE_OWNERS` pins for it) may register such a service, and only as a suite of its own; a key read for a service outside a suite of its own answers `null`. The Accounts page says on each account which worker reads its key. The key itself is given on the Accounts page like any other (`secret://<SERVICE>_<ACCOUNT>_KEY`, connect its only reader). A key that opens the secrets store itself (a 1Password service account's, once secrets are kept in 1Password) is never kept in the store it opens: it would be needed to read itself.

**A sign-in a worker drives (`connect/worker-steps`).** Some networks connect cannot reach itself: a chat bridge on the machine signs in with a QR code, a code, a phone number or a password, and keeps the session itself. Connect owns the contract such a worker answers, so its page draws every one the same way. The worker exports `export const { step, cancel, forget } = workerSteps("<worker>")` from its `src/contracts.ts` and starts each handler with `yield* fromConnect`, which refuses every caller but connect (`NotConnect`):

- `<worker>::sign-in::step { service, account, sign_in_id?, input? }` answers the next step: `{ show: "qr", data, expires_at, sign_in_id }`, `{ show: "code", code, expires_at, link?, sign_in_id }`, `{ ask: [{ name, label, kind }], sign_in_id }` (one to four fields; `kind` is `text`, `password`, `phone` or `code`), `{ done: { id, name } }`, or `{ refused: { why } }`. The answers to asked fields come back in `input`, at most four, each up to 512 characters; they go into that one call and nowhere else.
- `<worker>::sign-in::cancel { service, account, sign_in_id }` stops one in progress; `<worker>::sign-in::forget { service, account }` signs the account out where it is kept. `service` is the row's own service, which Connect passes and no page or caller chooses: one worker may register several such services (one per network, `messages-matrix-whatsapp`, `messages-matrix-signal`), each a suite of its own, and an account is named by the pair.
- Each is internal, never observable (a step's input can hold a password), and marked `nobody_else`. The worker imports `iii-effect/private`, puts the three ids in agent-guard's `DEFAULT_DENY` and denies them in its `iii-permissions.yaml`. A network unreachable for now is `StepUnavailable`. Connect draws a code's `link` only as an https address at an origin the service's description lists, checked before anything shows it (`shownLink`). The three ids are built at run time by `workerSteps(<worker>)`, not written in `src/contracts.ts`, so whatever lists a worker's functions from its contracts, such as a deployment's generated denials, has to be taught them.

**What the Connections page tells a person (`connecting`).** A description says where a person gets everything its sign-in asks for, so no row shows a form nobody can fill: `connecting.key_from` for a key, `app_from` for an OAuth app whoever runs the engine registers, `site_from` for an address each account gives, `fields_from.<name>` for a plain field without a default, each `{ url?, how? }` (an https page with no user in it, what to do there in plain words, or both). A service that cannot be connected yet says `connecting.not_yet` with what it waits for, and the page offers no form. `connecting.part_of: "<service id>"` draws it on another service's row, when both are one thing to a person (a store's website beside its app); `connect::services::list` keeps it only when both services are the same worker's. `pnpm check:worker` fails a service that asks for something it gives no source for; the services from before that rule wait in `scripts/connection-sources-pending.json`, which only shrinks.

**Clients of iii's MCP door (`connect::mcp-clients::*`).** A coding agent reaches iii through the MCP door (the worker `mcp-server`) with a bearer of its own, one per agent. The person makes one on the Connections page with a label (`connect::mcp-clients::create`): connect makes the bearer, 32 random bytes as lowercase hex, writes it straight to the secret store as `secret://MCP_SERVER_CLIENT_<ID>_TOKEN` (connect its only reader), keeps the client's id, label and the bearer's lowercase hex SHA-256, and answers the client's id and label, never a secret's name; the page shows the label and says the key is kept in the secret store. `connect::mcp-clients::revoke` takes a client back: it stops being listed at once, and its bearer is deleted. `connect::mcp-clients::list` answers the active clients as `{ id, label, digest }` to the worker `mcp-server` alone (`NotOwnerOf` for any other caller), never observable; no function answers a bearer. All four are denied to agents.

## How a sign-in stays alive

- **Before a request.** A token within `renew_ahead_seconds` of running out is renewed first, one renewal at a time per account however many calls wait.
- **When a service refuses a token.** A `401` renews the token once and sends the request again. A refused request did nothing, so this is safe for any method.
- **On a schedule.** Each account is checked against its service every `check_every_hours`, which also renews it, so a sign-in that was revoked is found before something needs it.
- **When a service is unreachable.** The sign-in is kept, the call fails with `ServiceUnavailable`, and nobody is asked to do anything. The service is asked once more at once, then not again for `renew_again_seconds`, however many calls are waiting.
- **A token that never expires.** A service that gives no refresh token and no expiry (a GitHub OAuth app, Slack without rotation) is used until it refuses; then the account needs a person at once.
- **When a working sign-in comes back.** An account that needs a person is tried again whenever its sign-in changes in the token store. If the service accepts it, the account is connected again by itself. A sign-in in the store with no account behind it, as after the engine's records were lost and the store was restored from a copy, becomes an account again the same way: the stored sign-in names its OAuth client, and the service says who it is.

A service that replaces the refresh token at every renewal will not give a lost one again, so a renewal is never dropped once it has been asked for: nothing can interrupt it between the request and the save, and if the token store will not take the new sign-in, connect keeps using it from memory and offers it to the store on every later call and when it stops.

The store is written only when the refresh token changes, because that is what gets a sign-in going again after a restart. A service that keeps its refresh token (most do) costs the store one write at sign-in and none after; the access token of the hour lives in memory. A service that replaces it (Todoist does) costs one write per renewal.

## What still needs a person

The account becomes `needs_sign_in` with a reason, `connect::accounts::on-changed` is called once, and calls fail with `SignInRequired`, which carries the sign-in link. The record keeps the reason, and why the last renewal or check failed (`last_error`), as the sentence connect said, with the phrase it was said from (`{ id, args }`) beside it in `reason_said` and `last_error_said`, which is what connect reads: an older connect must still read what a newer one wrote, and one that rolled back reads the sentence as it always did and ignores the phrase, where a phrase in the reason's own place would make it drop the account. A reason with no phrase of connect's beside it (one written before connect kept phrases, which held free text) reads back as "unknown earlier failure", and is written back that way when the account is renamed. Signing in again under the same name restores the account; nothing that uses it has to change. This happens when:

- the person removed the app at the service, or the service ended the sign-in (a changed password, a security reset);
- the service refuses a token that was just renewed, or stops allowing it to read the account;
- the answer to a renewal was lost on the way, twice in a row. The service may have replaced the refresh token without the new one arriving. Connect cannot tell, so it asks again later with the one it has; if that one was spent, a service like Todoist ends the sign-in, and the person signs in again. One person being one account keeps that to the one account;
- connect restarted while the token store was refusing a renewed sign-in;
- the service worker changed where the service's API lives. The token is bound to the address it was issued for and is not sent to a new one until the person confirms by signing in;
- the service worker asks for more permissions than the account granted. Connect does not detect this: the service starts refusing those requests, and the person connects again;
- the service refuses an account's API key, or the key is gone from the store.

## Where things are kept

| What | Where |
| --- | --- |
| Sign-ins (the refresh token, and the access token it came with) | The token store: one value per account, named `connect.<suite>.<account>` |
| API keys and OAuth client secrets | The token store, under names the person or operator chose. Connect keeps only the `secret://` reference |
| Accounts, services, the default per suite, OAuth clients (registered or set by the operator) | iii's `state` worker, scopes `connect.*`. No secrets, but each account's name at the service (usually an email address) |
| Sign-ins in progress | Memory, for `sign_in_minutes`. A restart means clicking Connect again |

Connect keeps everything secret in iii's own `secrets` worker, through four of its functions; [`src/token-store.ts`](src/token-store.ts) is that and nothing more (its interface exists so tests can stand in for the worker):

| Connect needs | iii's `secrets` worker |
| --- | --- |
| Read the value under a name | `secrets::resolve`, through `iii-effect-adapters/secrets` |
| Write a value only if the stored one is still what was read | `secrets::compare-and-set` |
| Delete a name | `secrets::delete` |
| Be told when a name changed, without the value | `secrets::on-changed` |

Connect is the only consumer of each sign-in it keeps. A delivery is a separate secret, a copy readable by the worker it was delivered to (see Every route goes through this page). Where the values finally live (the worker's own vault, or 1Password behind it) is the `secrets` worker's business, not Connect's: Connect names a credential by `secret://NAME` and never learns where it is kept.

**No service worker can obtain a token or a key any other way.** A service worker holds no credential and no reference to one: it calls `connect::request`, connect reads the store, adds the credential to that one request, and returns only the answer. Nothing in connect's functions or events returns a token, a key or a client secret; a credential a service echoes in a text answer is blanked to `[withheld]`, and `api.withhold` removes credentials a service puts in its own answers by field name. Connect follows redirects itself: within the service's origin with the credential, to anywhere else with nothing of it, never to plain HTTP, and the store is written with connect as the only reader. What the store itself lets other workers do is the store's guarantee, not connect's: see [Trust](#trust).

The worker sets `III_DISABLE_TRACE_PAYLOADS=1` for itself: iii's SDK otherwise copies every function's input and output into traces, which for this worker would be the code a service sends back with a sign-in and everything read from a person's account. Wide events carry the service, the account's name, the method, the path and the status. Effect's own HTTP client span, which records a request's address, path and query, is off for every request connect sends. For a templated request connect records one in its place with `url.template`, and `url.path` and `url.full` holding the template with every query value redacted. Every other request (a plain path, a redirect connect follows, an address a service listed, a signed request, a sign-in by code, AWS's and Amazon's APIs) gets a span of connect's that says the method, the description's template when there is one, and the status: never an address, a path or a query, so a code's id or an address a service chose stays out. A failure connect logs (a kit that cannot register, a check of its own address) is logged by its tag, status, code or kind, never a message.

**What connect says.** Every failure connect raises with a reason (`SignInFailed`, `SignInRequired`, `ServiceUnavailable`, `ServiceRefused`, `UnexpectedAnswer`, `RequestRefused`, `ServiceRejected`, `InputRefused`, `NotRenamed`, `ServiceKept`, `NotAKeeper`, the OAuth and token store failures), every reason it stores and every reason it announces is one of its own phrases, from a closed table (`src/said.ts`, one file of phrases per source file in `src/phrases/`), rendered from the phrase's id and typed arguments. An argument is only a name a service or a suite registered under (letters, digits, spaces and `.&'+()-`, 1 to 48, which registration holds), a whole number, an OAuth error code connect knows, or another phrase. So a service's message, an address, a path, a header, a secret's name, who the service says signed in, and an account's label never reach a reason: a sentence about another person's account says "this account" or "another account of <service>". Beside `reason`, such a failure carries `said`, the phrase's `{ id, args }`. Connect says a failure again only when it built that very failure; one that came over the bus from another worker is said as one generic phrase, and its `reason` is never read. `src/failures.ts` is the one place these failures are built, which `tests/said-boundary.test.ts` holds by reading every file's imports.

## Adding a service

```sh
pnpm new-service notes Notes "Reads and writes a person's notes, for any Notes account connected through the connect worker."
```

makes `workers/notes`, package `notes`: a service worker that passes every check as it is, with a description of the service, one function (`notes::items::list` in `src/functions.ts`), its test on a stand-in for connect, README, skill and permissions. It points at a placeholder API until `src/service.ts` says where the real one is. The description is one line without `"`, `: ` or ` #`. Then:

1. **Describe the service** in `src/service.ts` (fields below). Ask for the scopes the functions need and no more: adding one later means every connected account signs in again.
2. **Write one contract per operation** in `src/contracts.ts`: `<service>::<things>::<verb>` with the verbs `list`, `get`, `create`, `update`, `delete`, plus the service's own where it has them. Give every input `account` and the shared `Failure`, both from the service, and every output a schema of the fields you stand behind. Ids that go into a path get a pattern such as `^[A-Za-z0-9_-]+$`. Every value in a path goes through `connect::request`'s `params`, with `{name}` where it goes, encoded as one segment, or `{name*}` for a value of several `/`-separated segments, each encoded: connect checks and sends the filled-in URL, and its spans and failures name only the template. A placeholder without a param, a param without a placeholder, and a value or segment that is empty, `.` or `..` are refused before anything is sent. google-drive's file is `path: "/drive/v3/files/{fileId}", params: { fileId }`. For a raw passthrough, `{+name}` puts in a path the caller gave whole and already encoded, as it is: only after a fixed prefix (`/api/v4/{+raw}`), only RFC 3986 path characters and well-formed `%XX`, no empty or dot segment, and recorded as `<raw path>`. Never put two placeholders side by side (`{task}{suffix}`): the second can only be a literal part handed over as a param, which goes out as part of one encoded segment (`/close` as `%2Fclose`) and is refused when empty. Write the literal into the template, one template per variant (`/tasks/{task}/close`); `pnpm check:worker` and the stand-in below refuse such a template.
3. **Implement each** with one `service.send(…)`, decoded with `service.as(schema)`.
4. **Test** with `withConnect(functions, answer, { service: service.service })` from `connect/testing`: assert what was sent and what came back. Given the description, the stand-in fails the test where connect would refuse: a description it would not register, a path it would not send, a 200 the description calls a failure. `answer` may be a function of the request, or one of connect's own failures (`new SignInRequired({…})`, `new AnswerTooLarge({…})`); for a download, answer `{ status: 200, body: "<base64>", content_type }` when `sent.answer === "base64"`, as `workers/google-drive/tests/bytes.test.ts` does. `labels` and `account` set what `service.find` sees, such as a site. Assert a refusal by `refusedWith(failure)`, which is `{ status, code }` (`code` `other` when absent), never by the service's words: `assert.deepEqual(refusedWith(result.failure), { status: 404, code: "NOT_FOUND" })`. What was sent, and what `answer` is given, has its path filled in from the template and no `params`; a stand-in of `connect::request` written by hand gets the same with `asSent(input)`. A worker whose paths are templates asserts, for each function, the exact request it sends: `assert.deepEqual(sent.map(wentTo), ["POST /api/v1/tasks/t1/close"])`, `wentTo` giving the method, the filled-in path and the query sorted by name, as `workers/firecrawl/tests/request-paths.test.ts` does; `pnpm check:worker` wants a test asserting a sent path in every worker that sends connect a templated path.
5. **Document** in README, `skills/SKILL.md` and `iii-permissions.yaml`: reads may be open to agents, anything that writes in a person's name needs approval. Without `identity` a key is linked untested: say so rather than promising a bad key is caught when it is linked.
6. **Check**: `pnpm fix` formats and fixes what it can; `pnpm check`, `pnpm check:public`, `pnpm typecheck` and `pnpm test` must pass. `check:public` reads a host on an unusual suffix as private; a real service's public address gets `check-public: allow <reason>` on its line.
7. **Prove it**: with connect and the worker running, connect an account on the page and `pnpm call <service>::<things>::list`.

`connect/service` is what a service worker's code imports from connect. Its contracts, and its page in iii's console, import `connect/service-contract` instead: the failures (`AccountNotFound`, `SignInRequired`, `ServiceRefused`, …), `Id`, and `serviceContract({ id, name })`, which gives the `account` field and `Failure` that `defineService` gives, with nothing of connect that runs and none of connect's own contracts. `connect/service` re-exports all of it; `connect/contracts` re-exports only what connect's own functions use: `AccountLabel`, `AccountNotFound`, `AnswerTooLarge`, `ServiceUnavailable` and `SignInRequired`.

`connect/service` gives:

| From `defineService(description)` | For |
| --- | --- |
| `service.send({ account, method, path, params?, query?, body? })` | One request as the account; the answer's body, or `ServiceRefused` for a non-2xx status: `status` is the HTTP status, `code` the service's machine code, read at the first of the description's `errors.at` that holds one of its `errors.codes` (`other` when none does, absent without `errors`), and `reason` what the status means in connect's words (`does not allow this`). The service's own message is never passed on, since it may echo what the request carried: branch on `status` and `code`. `statusMeant(status)` gives the same reason to a worker that builds a `ServiceRefused` from an answer it read itself. Query values and params left undefined are not sent; numbers and booleans are sent as text. `body` is sent as JSON; `bytes: { base64, content_type }` in its place uploads a file as it is |
| `service.find(account?)` | The account a call would use, with its labels, without calling the service: for a rule's facts before the call |
| `service.download({ account, method, path, query? })` | A file or an image as it is: `{ base64, content_type }`. Larger than `most_answer_megabytes`: `AnswerTooLarge`. For an endpoint that answers with the file's bytes, such as Drive's `alt=media`; an API that wraps a file in JSON (Gmail attachments, base64url `data`) is read with `send`. The limit counts that JSON too |
| `service.as(schema)` | Decode an answer; a mismatch is `UnexpectedAnswer` |
| `service.account`, `service.Failure` | The input field and the failures every function shares |
| `service.registered` | A layer that registers the description with connect when the worker starts |
| `suites.google({ id, name, base_url, scopes })` | A Google service's description, with Google's sign-in filled in |
| `given(fields)`, `queryOf(query)` | Drop fields that were not given; query values as strings |

The description:

```ts
// An API key, for a made-up service
defineService({
  api: {
    base_url: "https://api.notes.example.com",
    headers: { "Notes-Version": "2" },
  },
  auth: {
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    type: "api_key",
  },
  id: "notes",
  identity: { id: "user.id", name: "user.email", path: "/v1/me" },
  name: "Notes",
});

// A sign-in, from workers/todoist
defineService({
  api: { base_url: "https://api.todoist.com", withhold: ["token"] },
  auth: {
    client: { type: "dynamic" },
    issuer: "https://todoist.com",
    rotating_refresh_tokens: true,
    scopes: ["data:read_write", "data:delete"],
    type: "oauth2",
  },
  id: "todoist",
  identity: { id: "id", name: "email", path: "/api/v1/user" },
  name: "Todoist",
});

// An operator's app at a service without discovery, shaped like GitHub
defineService({
  api: {
    base_url: "https://api.github.com",
    headers: { "X-GitHub-Api-Version": "2022-11-28" },
  },
  auth: {
    authorization_endpoint: "https://github.com/login/oauth/authorize",
    client: { type: "operator" },
    issuer: "https://github.com",
    scope_separator: " ",
    scopes: ["repo", "read:user"],
    token_endpoint: "https://github.com/login/oauth/access_token",
    type: "oauth2",
  },
  id: "github",
  identity: { id: "id", name: "login", path: "/user" },
  name: "GitHub",
});

// A service of a suite, from workers/gmail
defineService(
  suites.google({
    base_url: "https://gmail.googleapis.com",
    id: "gmail",
    name: "Gmail",
    scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
  })
);
```

### A service at each account's own address, or with clients of its own

Four shapes need more than a description of one place.

**Each account has its own site**, such as a Zendesk subdomain or a self-hosted GitLab. Write `{site}` wherever the account's value goes, and say what kind of value it is:

```ts
// A key sent as basic auth, at the account's own subdomain, shaped like Zendesk
defineService({
  api: { base_url: "https://{site}.zendesk.com" },
  auth: { in: "basic", type: "api_key" },
  id: "zendesk",
  identity: { id: "user.id", name: "user.email", path: "/api/v2/users/me" },
  name: "Zendesk",
  site: { example: "acme", kind: "label", name: "Your Zendesk subdomain" },
});
```

- **`kind`.** Use `label` for one part of a host name (`acme` in `acme.zendesk.com`) and `host` for a whole one (`gitlab.example.com`). The page asks for it under `name`, with `example` as the hint. An agent passes it as `site` to `connect::accounts::sign-in` or `link`.
- **Where `{site}` goes.** Every address that differs per account holds it. For a sign-in that means `issuer` as well as the endpoints. A filled-in address must be HTTPS and a public host name, or the account is refused. A `host` site names no port, with one exception: a device of the tailnet connect's own `public_url` is in (`<device>.<tailnet>.ts.net:<port>` when connect's own address is `https://<hub>.<tailnet>.ts.net:<port>`), for a device whose 443 serves something else. Such a name resolves only inside that tailnet. With a port, another tailnet's names, deeper names and IP numbers are refused; without one, any public host name is taken as before, another tailnet's MagicDNS names included (which this engine cannot resolve). Connect's own host is never a site, on any port, nor its own origin when it runs on this machine. (Whether `tailscale serve` adds its identity headers to a request the serving machine sends to itself, which connect's delivery pages trust, is not established; with connect's own host refused as a site, connect never sends one.) An account's site is judged again whenever its credential is used, by where connect is then: an account whose site no longer fits is refused with `SignInRequired` and left as it was.
- **One account, one site.** The account keeps its site, so a function never names one: `service.send` goes to the account's site, and `service.find` returns it as `site`. The same person at two sites is two accounts.
- **OAuth apps per site.** A provider that has no app shared by every site (self-hosted GitLab, Zendesk without a global client) needs an operator app registered at that site, set with `connect::clients::set` and its `site`. Connect holds one app per service, so only accounts at that site can sign in; setting another site's app replaces it. Where accounts are at several sites, use a key; Zendesk's API tokens and GitLab's personal access tokens both work.
- **Testing.** In a test, `withConnect(functions, answer, { service: service.service, account: { site: "acme" } })` sends to that site, and without it to `site.example`.

**The API's clients get their own tokens**, and no one signs in, as with Tailscale's OAuth clients:

```ts
// A client that gets its own tokens, shaped like Tailscale
defineService({
  api: { base_url: "https://api.tailscale.com" },
  auth: {
    scopes: ["devices:core:read"],
    token_endpoint: "https://api.tailscale.com/api/v2/oauth/token",
    type: "client_credentials",
  },
  id: "tailscale",
  name: "Tailscale",
});
```

- **What the person does.** They link the client as they would a key: the client id as `user`, the secret in the secret store, named by reference. There is no sign-in and no click past that.
- **Checked at linking.** Connect gets a token while linking, so a client the token endpoint refuses is not linked. Without `identity`, two clients are told apart by where their secrets are kept.
- **Tokens.** Connect gets a token when one is needed, keeps it in memory only, reuses it until shortly before it runs out, and gets a new one when the API refuses it. The worker sees neither the token nor the secret. A client the token endpoint refuses with a 401 or 403, or `invalid_client`, needs the person to link it again.
- **Options.** `scopes` are sent only when given. `auth_method` is `basic` (the default, as RFC 6749 prefers) or `post` for a token endpoint that wants the secret in the form. Only `basic` is covered by a test so far. Which of the two Tailscale's endpoint takes, and its scope names, are not proven here; its documentation sends the form, so check before copying the example.

**A sign-in through AWS IAM Identity Center**, where a person signs in once at their organization's access portal and each request runs as an AWS account and role chosen per call, as the `aws` worker does:

```ts
// Shaped like the aws worker's description
defineService({
  api: {
    base_url: "https://portal.sso.{region}.amazonaws.com",
    pass_headers: ["mcp-session-id"],
    send_headers: ["mcp-session-id", "mcp-protocol-version"],
    signed: [
      {
        base_url: "https://signed.example.com",
        name: "mcp",
        region: "us-east-1",
        service: "aws-mcp",
      },
    ],
  },
  auth: { scopes: ["sso:account:access"], type: "aws_identity_center" },
  id: "aws",
  name: "AWS",
  site: {
    example: "example.awsapps.com",
    kind: "host",
    name: "AWS access portal",
    region: "Identity Center region",
  },
});
```

- **What the person does.** On connect's page they give the account a name, the access portal's host and the region Identity Center lives in. Connect registers a public client with Identity Center for that sign-in (`RegisterClient`), starts a device authorization for `https://<portal>/start`, and shows AWS's link and the code to check there. The link is connect's own, built from the host of AWS's verification page (https, an AWS host, no user, password or port) and the code (letters and digits in dash-joined groups, at most 32): `https://<host>/?user_code=<code>`; nothing else of what AWS answered is shown, and a code of any other shape does not start the sign-in. The page updates by itself while connect asks AWS for the token at the pace AWS sets, waiting longer on `slow_down`. Nobody registers an app.
- **The account.** It is named by its portal: `identity` is `{ id: "https://<portal>/start", name: "<portal>" }`, one account per portal. The client's secret and its expiry are kept with the tokens in the token store. Connect renews the token with the refresh token while the client's secret lasts; after that the account asks the person to sign in again. Removing it signs it out at AWS (the portal's `Logout`). A sign-in made elsewhere cannot be imported, since it belongs to the client that started it.
- **Portal requests.** `connect::request` sends the token to `api.base_url` in AWS's `x-amz-sso_bearer_token` header. `{region}` is filled in only with a name shaped like AWS's regions (`^[a-z]{2}(-[a-z]+)+-\d$`).
- **Signed requests.** With `sign: { origin, account_id, role, wait_seconds }`, the request goes to the `api.signed` origin named, signed with SigV4 for its `service` and `region` with the role's temporary keys (`GetRoleCredentials`). The keys stay in memory, per sign-in, account and role, until five minutes before they run out, and are dropped when the account is removed or signed in again; they are never stored or returned, and the exact keys are blanked in every answer and in the headers passed back. Connect waits `wait_seconds` (up to an hour) for the answer and never sends a signed request again by itself. A role the portal refuses comes back as status 403; a token it refuses is renewed once.
- **What this does not cover.** The person behind a sign-in is not named (one sign-in per portal), and objects are not carried between S3 and iii's storage.

### A sign-in by code

Some services sign a device in with a short code the person confirms on the service's own site, as Plex's link does, instead of an OAuth app. `auth.type: "pin"` describes one:

```ts
auth: {
  type: "pin",
  start: { path: "/api/v2/pins", query: { strong: "true" } }, // POST under api.base_url
  id: "/id", code: "/code", expires_in: "/expiresIn",           // JSON pointers into its answer
  poll: { path: "/api/v2/pins/{id}", query: { code: "{code}" }, every_seconds: 2 },
  token: "/authToken",                                          // in a poll's answer, once confirmed
  link: "https://app.plex.tv/auth#?clientID={client}&code={code}&context%5Bdevice%5D%5Bproduct%5D={product}&forwardUrl={return}",
  origin: "https://plex.tv",                                     // where start and poll go, when not api.base_url
  in: "header", name: "X-Plex-Token",
  client_header: "X-Plex-Client-Identifier",
  product: "iii", product_header: "X-Plex-Product",
},
identity: { path: "/api/v2/user", id: "uuid", name: "username" },
```

- **Where the code is asked for.** `start` and `poll` go to `api.base_url`, or to `origin` when given (https, a bare origin): every service of a suite that signs in at plex.tv says `origin: "https://plex.tv"`, so a sign-in started from any of them asks plex.tv.
- **What the person does.** **Sign in** on connect's page asks the service for a code and shows it, large, with the service's name and the address it is confirmed at, and a button to the service's `link`. A sign-in started by a link is shown first and asks the service nothing until the person continues on connect's page, whose form is a POST that starts it only when its `Origin` is exactly connect's public address. One code waits per account: starting again shows the one waiting. That address is filled in with the code, this connect's id, the product's name and `{return}`, connect's own page for this sign-in, each URL-encoded. They sign in there and allow it. The page updates by itself while connect asks for the token every `every_seconds` (2 when left out), until the poll's answer has it, the service says the code is gone (404 or 410) or refuses the sign-in (401 or 403), or the code's `expires_in` or the `sign_in_minutes` setting, whichever is sooner, runs out. Asked to slow down (429), it waits as long as `Retry-After` says, else twice as long, up to a minute. Answers are read as every service answer is: a start answer connect cannot read with certainty refuses the sign-in, and such a poll answer, or a poll that does not get through, is said once by its kind (never its message, which may hold the poll's address with the code) and asked again. At most 50 sign-ins wait at once, as with OAuth sign-ins: whoever reaches the start page can start one. Nobody registers an app.
- **The account.** Connect asks the service who signed in (`identity`, required), applies the same rules as any sign-in (an account keeps its person, a person has one account per suite), and keeps the token in the token store like an OAuth sign-in's. One sign-in turns on the services of the suite that sign in by code and that the same worker registered as the service it started from: a service another worker put in the suite stays off, since nobody chose to give it the token. The token is never shown or returned, and `api.withhold` keeps it out of the service's own answers (Plex puts it in `authToken`).
- **This connect's id.** `client_header` names connect to the service on every request, the code's start and polls included, with `product` in `product_header`. Connect makes the id once, keeps it in state (`connect.pin_client`) and puts it on the account. It is no secret.
- **Requests.** `connect::request` sends the token in the `name` header, beside the two above. Nothing renews such a token: when the service refuses it, the account needs the person to sign in again, as a key that stops working does.
- **What connect refuses at registration.** A `link` that is not an https address holding `{code}`, an `origin` that is not an https bare origin on a public host (not this machine, a home network or a tailnet), a poll path without `{id}`, start or poll paths that are not paths, the same header twice or `Authorization` among them, no `identity`, a site, or a delivery. `api.headers` may not set the token's header.

### Origins an account discovers

Some accounts reach places the service lists only once someone is signed in: the Plex servers shared with a person, each at addresses of its own and with a token of its own. `api.discovered` says where that list is and how far connect may trust it; `connect::request` with `target: "<item id>"` then sends to that item, and only connect ever holds its token.

```ts
api: {
  base_url: "https://clients.plex.tv",
  discovered: {
    from: { path: "/api/v2/resources", query: { includeHttps: "1", includeRelay: "1" } },
    items: "",                 // JSON pointers into that answer
    id: "/clientIdentifier",
    token: "/accessToken",
    uris: "/connections",
    uri: "/uri",
    bounds: {
      host: "^([0-9a-f-]+)\\.([0-9a-f]{32})\\.plex\\.direct$",
      address_group: 1,       // the IP address, dashes in place of dots or colons
      same_group: 2,          // the item's own certificate
      private_if: "/owned",
      local_if: "/local",
      last_if: "/relay",
    },
    cache_seconds: 300,
    answers: [
      {
        path: "/api/v2/resources",
        keeps: { list: { fields: { clientIdentifier: "string", name: "string", owned: "boolean", provides: "string" } } },
      },
      { path: "/api/v2/user", keeps: { fields: { uuid: "string" } } },
      { path: "/api/v2/user/view_state_sync", keeps: { fields: { consent: "boolean" } } },
    ],
  },
},
```

- **The list.** Connect reads `from` itself, with the account's token, at `api.base_url`, and follows no redirect. It reads it as it reads every answer: one that is not JSON, nests past the bound, or has field names this runtime cannot be trusted to read fails the request rather than being walked. An answer with no list there reaches no target, and a list that names one id twice is refused whole. It is kept in memory for `cache_seconds`, and read again at once when a target is not in it, none of a target's addresses answers, or the target refuses its token, though never twice within ten seconds for one account, and one read at a time: a caller naming targets at random, or asking for answers that name what the list does not hold, costs one read per ten seconds, and one more at most. A refused account token is renewed once, as for any request. A worker that reads `from` through `connect::request`, under any spelling of its path (another case, an extension such as `.json` or `.xml`, more segments), gets the list as JSON only. The request takes no `accept`; an answer that is not JSON is replaced with the note above; each item's token field is withheld, whether or not `api.withhold` names it; and every item token connect keeps for the account is blanked from the bytes, whatever their form.
- **What an answer may hand back.** Nothing of a discovered service's answer reaches the caller except the fields its worker declared for that path, of the declared types. `api.discovered.answers` lists, for each path a worker reads without `target` (as it names it, without its query), what its answer `keeps`: `"string"`, `"number"`, `"boolean"`, `{ list: <kept> }`, or `{ fields: { <name>: <kept> } }` (`src/answer-kept.ts`). Connect copies those fields out of the parsed answer one by one and drops the rest; a field or a list's entry not of its declared type is dropped too. The answer's status is kept, its content type is `application/json` (none for an empty answer), an answer whose status is not 2xx (a refusal, an error, a redirect) comes back as its status and counts with no body, and of its headers only a whole number in `Retry-After` and the standard rate-limit headers is kept: a header is no declared field, and a location or a link can carry what the body may not. No redirect is followed: a redirect is the answer, its location dropped. A declaration without `answers`, as one saved before the field existed, keeps nothing: the service is still known and its targets reached, and every answer without target is withheld. The copy is `connect/answer-kept`'s `copiedOut`, which a worker's tests can run its own declaration through. An answer at a path not declared is withheld whole; so is a 2xx answer that is not JSON (XML, a page, text, a download, anything asked for as base64) or not of the declared kind at its top. Registration refuses a declaration that keeps a field named like a credential (token, secret, password, jwt, cookie, session, credential, bearer, signature, authorization, or an api, auth, access or private key, in any case and spelling), the item token's field, or a field the service withholds, one that names a path twice or with a query, and one deeper than 16 levels. Every item token connect keeps for the account is blanked from the bytes before anything is copied, whatever its form or length: the list is read before the request when none was read within `cache_seconds`, and a request fails when it cannot be, since what to blank is not known.
- **A second look at what is kept.** A kept string that assigns a credential with `=`, `=>` or `:` (`?X-Plex-Token=…`, even encoded; `src/credential-text.ts`, `src/plain-text.ts`), could be JSON itself, or would decode further is blanked, that string alone (`src/discovered-check.ts`): a server a friend shares named `Secret: Lair` shows its name blanked, and the list still comes back. An answer naming, under the field `id` points to, an item the kept list does not hold makes connect read the list again (within the ten seconds a read stands in, once however often it is asked), blank the answer with what it now holds and copy it out again; still naming one, it is withheld and the request fails with `ServiceUnavailable`, which says the request was sent, so a write is not repeated on it alone; a read of the list that fails at that point is answered the same way. What this second look cannot see is a token standing alone in a declared field whose name is like no credential's, of a server added since the list was read: it is what the worker declared, so a worker keeps only fields that hold no credential, and connect blanks every token it knows before anything is copied.
- **Which addresses may carry an item's token.** Only addresses that pass every one of these checks:
  - one of that item's own, in the list connect read;
  - `https`, with no user or password in it;
  - its whole host matches `bounds.host`, and ends in the fixed domain the pattern ends in;
  - every address of the item names the same `same_group` (plex.direct's certificate hash, so TLS completes only with that server), and no other item names it, though an item the account owns keeps a certificate that only items shared with it also name. When they disagree, none of the item's addresses is used.
  - its `address_group` decodes to an IP address (dashes become dots, or colons) that is never loopback, unspecified, link-local, multicast, reserved, for documentation or benchmarking (where no server lives), in the shared address space of RFC 6598 or Tailscale's IPv6 range (where tailnets live), or IPv6 that carries any IPv4 address (IPv4-mapped, IPv4-compatible, NAT64, 6to4) or is site-local;
  - private ranges (RFC 1918, and RFC 4193 for IPv6), and addresses whose `local_if` flag is set, only for an item whose `private_if` flag is exactly `true`. Addresses whose `last_if` flag is set (relays) are tried after the rest.
- **The request.** It goes to each allowed address in turn until one answers, with the item's token where the account's would go and none of the account's. It follows no redirect: a redirect is the answer. Both tokens are blanked in the answer and the headers passed back, and neither is on its wide event or a span. A failure names the target and how many of its addresses each check refused, never an address. `target` is refused together with `sign`, for a service that declares no `api.discovered`, and for a request that names another address than a path of the target or carries an input of the person's (`{"$input": …}`), which fills only where its declaration says, at the service's own origin. Registration refuses a declaration whose `host` is not a regular expression starting with `^`, offering no alternatives (`|` outside a character class), and ending, after its last group, in a fixed domain of two labels or more and `$` (`\.plex\.direct$`), whose two groups are not distinct groups of it, or whose sign-in sends no token with each request.
- **What this does not cover.** Where a host name really resolves is up to its DNS. Connect judges the address the name spells, and the certificate check is what makes another address useless.

**A sign-in as a device of the person's Amazon account**, as Audible's apps register (and mkb79/Audible, audible-cli and Libation after them):

```ts
// Shaped like the audible worker's
defineService({
  api: { base_url: "https://api.audible.com" },
  auth: {
    app_name: "Audible",
    app_version: "4.60",
    device_model: "iPhone",
    device_type: "A2CZJZGLK2JJVM",
    domain: "amazon.com",
    header: "x-amz-access-token",
    os_version: "26.2",
    sites: ["api.audible.com", "api.audible.co.uk", "api.audible.de"],
    software_version: "46000856",
    type: "amazon_device",
  },
  id: "audible-app",
  name: "Audible",
});
```

- **What the person does.** The Accounts page shows **Sign in with Amazon** and asks for nothing. The sign-in tab shows a short code and Amazon's page (`https://www.<domain>/a/code`) and waits; the person signs in there and enters the code, and the tab says the account is connected. Behind it, connect asks `POST https://api.<domain>/auth/create/codepair` for a code pair for a new device (a random 40-character serial and the description's `device_type`), then asks `POST /auth/register` with the pair and the description's app and device fields, at the interval Amazon gives (at least a second, longer while Amazon is busy), until Amazon registers the device, the code runs out (`sign_in_minutes` at most) or Amazon refuses. While the person has not entered the code, Amazon answers 401 `Unauthorized`; any other refusal ends the sign-in. Nobody registers an app. A start that comes from a link on another site shows a page asking to continue to Amazon first, and asks Amazon for nothing until the person continues from connect's own page; one account has one code waiting at a time, so starting again shows the code already waiting, and at most 50 sign-ins wait at once.
- **The account.** It is named by Amazon's customer: `identity` is `customer_info.user_id`, shown as `customer_info.name`. The refresh token, the ADP token and the device's private key are kept in the token store with the access token and its expiry, and the device's serial, type and customer id; no function answers any of them but the facts, below. The account keeps the stores it was connected for, and the `api.<domain>` it renews at: a description that moves either asks the person again.
- **Requests.** `connect::request` sends the access token in `auth.header` (`x-amz-access-token` for Audible, which refuses `Authorization: Bearer`). A request goes to `api.base_url`, or to the store its `site` names (`site: "api.audible.de"`), which must be in `auth.sites` now and was when the account connected; any other site, and a `site` for a service of another kind, is refused before the token is read or added. The path rules are the same as every request's, and no origin is built from input: a store is a host from the list, `https://<host>`.
- **Renewal.** A token near its end, or one an API refused, is renewed with `POST https://api.<domain>/auth/token` and Amazon's form: `app_name`, `app_version`, `source_token` (the refresh token), `source_token_type: refresh_token`, `requested_token_type: access_token`. Amazon keeps the refresh token. A 4xx answer but 429 (a device removed in Amazon's device list, or a sign-in Amazon ended) makes the account need a sign-in, once, with **Sign in again** on the page, and is never asked again by itself; a 5xx, a 429 or no answer is `ServiceUnavailable` and waits `renew_again_seconds`, as for every sign-in.
- **Removal.** Removing the account removes this device at Amazon, `POST /auth/deregister` with `deregister_all_existing_accounts: false` and the device's own access token, never the person's other devices. When that call fails, the account is forgotten here all the same, and the wide event says `deregistered: failed`; the device then stays in Amazon's device list until the person removes it there.
- **The device's facts.** `connect::accounts::device { service, account? }` answers `customer_id`, `device_type` and `device_serial_number`, which an Audible download's voucher is sealed for, to the worker that registered the service alone.
- **What this does not cover.** ADP request signing (the `x-adp-*` headers made with the device key), which Audible's bookmarks need; a country picker: the device registers at `domain`, `amazon.com` unless given, and an account that exists only at `amazon.de`, signing in through `amazon.com/a/code`, is untested; Amazon's sign-in page for accounts without a code; importing a registration made elsewhere. A description takes no `site`, `identity`, `suite` or `deliver`.

- `api.base_url` is the only origin the service's credential is sent to. `api.headers` are sent with every request, for an API that wants its version named; they may not carry a credential. `api.client_id_header` names a header that carries the client id of the OAuth app the account signed in with on every request, the who-am-I request included, as Twitch wants with `Client-Id`; it is only for a service signed in to with an OAuth app, and is refused where `api.headers` would refuse the name. `api.withhold` names fields removed from every answer that reads as JSON, whatever its content type, for an API that hands out a credential of its own. An entry `{ "path": "/api/v4/projects/*/variables", "fields": ["value"] }` removes them only from the answers of the endpoints the path names (every path that starts with its segments, `*` for any one segment), for a field that is a secret in one answer and harmless elsewhere, as GitLab's `value` is; it cannot reach into XML, CSV or JSONP, so a service that can answer those should not. Exactly what withholding covers: an answer that reads as JSON (after a byte order mark too, a number too large for a double read as `null`) has the fields blanked, and wherever an endpoint withholds a field what goes back, as JSON or as base64, is written from that parsed answer, never the service's own bytes, so a field given twice cannot slip through in its first copy. An answer meant as JSON or a page that is not JSON (truncated JSON, an HTML error page: its content type says JSON, `+json`, HTML or XHTML, or it begins with `{` or `[`) is not passed on there: the caller gets the service's status and content type, and `{"bytes": <its length>, "note": "an answer that could not be read, so nothing of it is passed on"}` in place of the body. An empty body stays `null`. What it does not cover: other answers pass as they are (a job's log, a raw file, an archive, an image, any other download), and a token in a plain-text or binary body is not seen. Withholding finds fields by name in JSON; a function that can hand back such a body is what a service marks `returnsCredential` or keeps from agents. `api.token_refused` is for an API that answers a refused token with 200 and says so in the body, as Slack does with `{"ok": false, "error": "invalid_auth"}`: `{ "field": "error", "values": ["invalid_auth", "token_revoked"] }` makes connect treat such an answer as a 401, so it renews the token or asks the person. `api.failed` is for an API that answers a failure with 200 and says so in the body, as Slack does with `{"ok": false, "error": "channel_not_found"}`: `{ "field": "ok", "equals": false }` makes connect answer such a reply with status 400, so the kit raises `ServiceRefused`, with the service's code when `errors` declares it. Connect asks for JSON unless `api.headers` names an `Accept`, or a call passes `accept` (such as GitHub's `application/vnd.github.raw`). It passes back the answer's `link`, `location`, `retry-after` and rate-limit headers as `headers`; page by cursor or by the next page's path, since a full next-page address is not a path.
- `errors: { at, codes }` names the service's machine error codes a worker may branch on: `at` is a JSON pointer to where a refusal's body puts its code (`/error`, `/error/code`, `/error/status`), `codes` the codes the worker needs (`["PERMISSION_DENIED", "NOT_FOUND"]`). `at` may be several pointers, tried in order: a refusal's `ServiceRefused.code` is the code at the first of them that holds one of `codes` (a number counts as its digits), `other` when none does, and absent when the description has no `errors`. A place holding an undeclared code is passed over, so a specific code read first wins over a general one only when both are declared. Only a declared code is ever passed on, never the service's message. `suites.google` declares, for every Google service (`googleErrors`, for one on Google's hosts outside the suite), Google's reason in the first two `error.details` and the first `error.errors` (`ACCESS_TOKEN_SCOPE_INSUFFICIENT`, `insufficientPermissions` and the quota codes) and then its canonical codes at `/error/status`.
- `identity` says whose the credential is: `path`, a `GET` under `base_url`, or `url`, a full address for a suite whose services have no who-am-I of their own (Google's userinfo, which `suites.google` fills in). `id` and `name` name fields of its answer, dotted for nested ones (`user.emailAddress`). It names the account on the page, keeps two people apart, and is the health check. It is required for a sign-in. For a key it is optional; without it a key is linked untested and two accounts are told apart by where their keys are kept. In a suite every service's `id` must give the same value for one person. A `url` is bound to the account like `base_url`: if it moves, the account asks to be signed in again.
- `auth.type: "api_key"`: `in` is `header` or `query`, `name` the header or parameter, `prefix` what goes before the key, such as `Bearer ` with its space. `in: "basic"` sends HTTP basic auth with the account's `user` and the key as the password, as Atlassian wants: the person gives the user (usually their email) when linking, and it is kept on the account. Zendesk's API tokens are basic auth too, with `email/token` as the user.
- `auth.type: "oauth2"` (authorization code with PKCE):
  - `client` is `{ "type": "dynamic" }` when the service lets an app register itself (RFC 7591): nobody creates an OAuth app. Otherwise `{ "type": "operator" }`: whoever runs the engine sets one up once ([above](#setting-up-a-suite-that-needs-an-oauth-app)). An app the operator set is used for either kind.
  - `issuer` is where the endpoints are discovered (RFC 8414). A service without discovery gives `authorization_endpoint` and `token_endpoint`, and `registration_endpoint` when it registers apps. Without discovery it is still given: the service's sign-in origin, such as `https://github.com`; an operator's app is bound to it.
  - `scopes` are what this service needs, spelled as the service spells them in its token answers. A token answer that lists its scopes as a JSON array, as Twitch's does, is read like one that spaces them. A sign-in asks for the scopes of the services being turned on, and a service is turned on only if all its scopes were granted. An account keeps only the granted scopes some service of its suite asks for, after a sign-in and after every renewal, the refresh token replaced or not: a scope the service says it granted beyond them is never stored.
  - `rotating_refresh_tokens` is `true` when each renewal returns a new refresh token.
  - `authorization_params` are extra parameters for the consent page.
  - `scope_separator` joins the scopes, a space unless the service differs. `scope_param` names the consent page's parameter for them when it is not `scope`: Slack takes a person's own scopes as `user_scope`.
  - `token_path` says where the person's token is in the token answer when it is not at the top: Slack puts it under `authed_user`. Whatever the service calls it, it is sent as a bearer token.
- `site: { name, kind, example }` is for a service whose address is each account's own, such as a Zendesk subdomain or a self-hosted GitLab: its addresses write `{site}` where the account's value goes (`https://{site}.zendesk.com`, and the same in `issuer` and the endpoints). `kind` is `label` (one part of a host name, such as `acme`) or `host` (a whole host name, such as `gitlab.example.com`); every address a site fills in is judged as the URL parser reads it (so `0x7f.1` is `127.0.0.1`): it must be HTTPS and must not be an IP number, a bare name or a local-network name. A name that only resolves to an inside address passes that shape; HTTPS certificates are what stop it. The page asks for it with `name`; `connect::accounts::sign-in` and `connect::accounts::link` take it as `site`. A link that names a site shows the person the address before they go there. The account keeps its site; signing it in again goes to the same one, a sign-in for another site is another account, and the same person may have one account per site. An account with a site cannot be rebuilt from the token store alone, because the store does not keep the site. An operator's app belongs to the site it was registered at (`connect::clients::set` takes `site`), and a service whose sign-in endpoints hold `{site}` must hold it in `issuer` too: a provider whose apps are per site (Zendesk without a global client, self-hosted GitLab) can then be signed in to at that site only; use a key for the others.
- `auth.type: "client_credentials"` is for an API whose clients get their own tokens, with no one signing in, as Tailscale's do: `token_endpoint`, optional `scopes`, and `auth_method` (`basic`, the default, or `post`). The person links it like a key: the client's id as `user`, its secret by reference. Connect asks for a token when one is needed, keeps it in memory only, and asks again when the service refuses it.
- `api.send_headers` names the protocol headers a request may carry in `headers` (`mcp-session-id`); `api.pass_headers` names answer headers passed back beside connect's own. Neither may name a header that carries a credential or belongs to the request itself (`authorization`, `cookie`, `set-cookie`, `host`, `content-type`, `x-amz-*`, `proxy-*`), and a request naming any other header is refused before it goes.
- `auth.type: "amazon_device"`: `app_name`, `app_version`, `device_type`, `device_model`, `os_version`, `software_version` (and `device_name`, `user_agent`) as the app reports them when it registers, `domain` (`amazon.com` unless given; one of Amazon's own marketplaces, kept as a fixed list in connect, since the refresh token goes there, and any other is refused), `header`, and `sites`, the stores, each a host name on the internet in lowercase as written (no address, however spelled: `0x7f.0.0.1` is refused; no name kept for this machine, a home network or a tailnet, such as `.local`, `.internal`, `.lan`, `.home.arpa` or `.ts.net`), checked again on every request: [above](#a-service-at-each-accounts-own-address-or-with-clients-of-its-own). `api.base_url` is `https://` and one of `sites`. It takes no `api.inputs` or `api.captures`: an input is bound to no store's path.
- `auth.type: "aws_identity_center"` with `site.region` and `api.signed`: [above](#a-service-at-each-accounts-own-address-or-with-clients-of-its-own). It takes no `identity`, no `suite` and no `deliver`.
- `suite: { id, name }` makes the service part of a suite. Every service of a suite must sign in the same way: the same `auth` but for `scopes`. Connect refuses one that differs.

Every address in a description must be HTTPS, or `localhost`.

Not supported yet, and worth a line under "Needs from Connect" in a service's pull request when it needs one: a second origin that takes the same token (Slack's `files.slack.com`), turning PKCE off for a provider that refuses it, and request signing other than AWS's (HMAC, Amazon's ADP).

## A person's secret in a request, and an answer's secret kept

Some requests must carry a secret the person holds, and some answers hand one back: gmail's `send-as::smime::insert` uploads a PKCS#12 file and its password, google-admin's `users::create` sends a password, gitlab's token creation gets back a token that should go straight to the secret store. connect carries these as inputs, built so that no caller can name a secret at all: what went wrong in `link` (a caller naming any secret connect can read, sent wherever the caller pointed) cannot happen here.

- **The service declares each input** in `api.inputs`: a name, what a person is asked for, its kind (`text`, or `file`, sent base64), where it goes (`fills`: each request path template it may go to, with the JSON pointers in that request's body it fills there, such as `/password`), and, for a file, `max_bytes` (1 MiB unless less is declared, never more than 5 MiB). An input may be `once`: connect deletes it after the first request that carried it was answered with success (a new user's password, an S/MIME key's password), and the page shows it as not given again. Registration refuses an input with no path, a path with `{+name}` or `{name*}` (so the path a request names is exactly one declared), a path with no pointer, a pointer that is not one into the body (RFC 6901, starting `/`), a name declared twice, a service and input name whose secret name (below) could pass the 128 characters iii's console takes for some account name, or `max_bytes` on a text.
- **The person gives each value on the Accounts page**, under the account: a text through the console's secrets field, kept as `secret://INPUT__<SERVICE>__<ACCOUNT>__<NAME>` (capitals, each dash written `_H`, so no two inputs share a name) with connect its only reader; a file read in the browser and handed to connect, which keeps it there itself. That is the one place a person's value crosses a function's input: a file's bytes go, base64, in `connect::inputs::set`'s input, because the console's secrets field takes only typed text. What holds it there: only the page may call that function (`callers: "app"`), connect keeps every function's input and output out of traces, nothing of it goes on the wide event, and the secret is written for connect alone. A secrets field that takes a file would end it (`docs/upstream.md`). Giving it again replaces it from the next request on; **Forget** deletes it, after the page asks to be sure. Only the page calls `connect::inputs::set` and `connect::inputs::remove` (`callers: "app"`), and the guard's default denies them to agents. Renaming the account moves its inputs, each copied for connect alone before any old one goes, and the rename refused with every input left where it was when a copy fails, each new name as it was before (what the rename wrote deleted, what the name held put back); removing it deletes them. At start, connect takes off every account an input recorded as given whose secret is not there (one given under an older name), so the page says **Not given**, as a request would.
- **A request names an input, never a secret.** In `body`, `{"$input": "smime-pkcs12"}` stands for that input of the account the request is made as. connect fills it in just before sending, and refuses the request before anything is read or sent unless every marker in the body stands exactly where its input fills at that path, and the input is declared, given for the account, still connect's alone, and the request goes to `api.base_url` at one of the input's path templates (as the request writes it, before params fill it). A marker anywhere else is refused, not filled, the one the worker put where it goes beside it included: a marker a caller hides in free-form data the worker passes on (google-admin's `customSchemas`) cannot pull the person's value into a field a read hands back. A request to a signed origin or an identity address takes none. A request carrying a filled input follows no redirect: the redirect is the answer. The value is never in `connect::request`'s input, its wide event or a span, and connect blanks it in the answer and the passed headers byte for byte, whatever its length (a token is blanked from eight characters, an input from one), as it is and URL-encoded and as a JSON string writes it (escaped quotes and backslashes, `\/`, and characters past ASCII as `\u` escapes in either case). The functions that send one stay marked as their act is, so an approval covers it as before.
- **An answer's secret, kept.** `api.captures` names a path template, the answer field holding the secret (`token`, or a dotted path) and the declared input it becomes. When a request to that path is answered with success, connect writes the field's value to the account's input, connect its only reader, and returns the answer with the field replaced by `{"$input": "<name>"}`; the worker and its caller never see it. A captured secret is used only as an input of the same service and account, and is delivered to no other worker. A request whose answer would be captured cannot ask for it as base64, and a successful answer that is not JSON, or holds the field as anything but text, is refused instead of passed back.

## Trust

Anything connected to the engine can call `connect::request`, and so act as any connected account, and can register a new service in an existing suite. A service id stays with the worker that first registered it, but that holds against registration only: connect keeps its records in iii's `state`, which any worker can write directly, descriptions and owners included. That is the engine's boundary, not this worker's: run it on an engine only trusted workers can reach, and let agents use the service workers' functions, not `connect::request`. Within that, this worker keeps tokens and keys inside itself, stores sign-ins with itself as the only reader (a delivery is a copy, readable by the worker a person allowed), sends each credential to the origin its account was connected for and nowhere else, never reads a sign-in as a key or a client secret, refuses a service that would join a suite with a different sign-in, and lets nobody but itself raise `connect::accounts::on-changed`. "The only reader" is as strong as iii's `secrets` worker makes it. In `secrets` 0.2 the function that grants access does not check who calls it, so any worker on the engine can make itself a reader of a sign-in and take it. Until that changes, treat every connected account as available to everything that can reach the engine, and connect only accounts for which that is acceptable.

**More than one person.** Every account on an engine is available to every caller on it: the engine does not yet say who is calling. Names, labels and one person per account keep two people's accounts apart on the page and in calls (`ada-work`, `bo-work`), but do not stop one person's agent from naming the other's account. Separating them needs the engine to carry who is calling on each invocation; until then, give each person their own engine.

## Files

| File | For |
| --- | --- |
| `src/contracts.ts` | Every function's contract, the `Service` and `Account` shapes, the failures (`connect/contracts`) |
| `src/said.ts`, `src/said-spec.ts`, `src/stored-said.ts`, `src/phrases/`, `src/failures.ts` | What connect says: its phrases by id, the `{ id, args }` a failure carries and a record stores beside its sentence, and the one place a failure with a reason is built |
| `src/traced.ts` | The span connect records in place of Effect's own for a request whose address no span may keep |
| `src/kit.ts`, `src/service-contract.ts`, `src/testing.ts` | What service workers import: `connect/service`, `connect/service-contract` (for contracts and pages) and `connect/testing` |
| `src/token-store.ts` | The token store interface and its iii `secrets` implementation |
| `src/records.ts`, `src/accounts.ts` | What is kept in `state`, suites, and which account a call means |
| `src/services.ts` | Registering a service, and the OAuth apps an operator sets |
| `src/service-owners.ts`, `src/callees.ts` | Which worker a service belongs to, which are offered now, and removing one |
| `ui/`, `src/console-ui.ts` | The Accounts page in iii's console, built with `@iii-dev/console-ui` (`pnpm build:ui`; `pnpm pack-worker` builds it), and how connect serves its files |
| `src/oauth.ts` | Discovery, client registration, the code exchange and renewal, on `oauth4webapi` |
| `src/grant.ts`, `src/credentials.ts` | The sign-in as it is stored, keys, and the one place a credential is handed out and renewed |
| `src/api.ts`, `src/request-headers.ts` | Requests as an account, pinned to the service's origin, and the protocol headers a service declares |
| `src/pin-sign-in.ts`, `src/pin-route.ts`, `src/json-pointer.ts` | A sign-in by code (`auth.type: "pin"`): the code, the asks for the token and the saved account, its page, and reading an answer by JSON pointer |
| `src/discovered.ts`, `src/discovered-bounds.ts` | Origins an account discovers (`api.discovered`): the list connect reads and keeps, requests to a `target`, and the bounds on which addresses may carry an item's token |
| `src/identity-center.ts`, `src/device-sign-in.ts`, `src/device-route.ts`, `src/signed.ts` | AWS IAM Identity Center: its OIDC and portal APIs, the device sign-in and its page, and requests signed as a role |
| `src/amazon.ts`, `src/amazon-sign-in.ts`, `src/amazon-route.ts`, `src/amazon-sites.ts`, `src/account-device.ts` | An Amazon device sign-in: Amazon's device API, the sign-in and removal, its page, the stores a request may name, and the device's facts for the service's worker |
| `src/sign-in.ts`, `src/keys.ts`, `src/routes.ts`, `src/pages.ts` | A sign-in from click to saved account, a key from reference to account, and the pages |
| `src/check.ts` | The scheduled check, and recovery when the store changes |
| `src/functions.ts` | The account functions |
| `tests/` | Sign-in, suites, keys, renewal and revocation against `tests/provider.ts`, a stand-in service with a real OAuth server over HTTP on loopback, with `iii-effect`'s test layer as the engine's state; no engine needed |
