# messages-bridges

A backend of [`messages`](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages) that reaches a person's own chats on WhatsApp, Signal and X, through the bridges running on the same machine. Callers use `messages::*`; this worker answers behind it, and a person sees only the networks' names (a row "WhatsApp" on connect's page, accounts `bridges:whatsapp:…`). The bridges keep each network's session in their own database. How it works, for whoever runs it: the bridges are [mautrix](https://docs.mau.fi/bridges/) bridges beside a private [Matrix](https://spec.matrix.org) homeserver, and this worker reaches the homeserver as one Matrix account of its own and each bridge's provisioning API, on loopback only, with tokens it reads from iii's secrets for each request.

## Install

```sh
iii call compose::add worker=messages worker=messages-bridges worker=connect
```

A network that signs in in a browser (X) needs [`web-sessions`](https://github.com/JustYannicc/iii-workers/tree/main/workers/web-sessions) and iii's `browser` too: `iii call compose::add worker=web-sessions worker=browser`.

Compose starts a registry bundle in a VM by default. This worker needs the Matrix homeserver and bridge provisioning APIs on the host's loopback. If those services run in containers, publish their API ports on host loopback only. Install Node on the host and leave the working directory at the bundle root. In `worker-compose.yaml`, replace this container’s VM scripts with the host command below.

```yaml
scripts:
  run: node dist/index.js
```

Keep the generated `worker`, `version`, `start_after` and `environment` or `env_file` fields. Put the `MESSAGES_BRIDGES_*` values below in that container's environment. The worker accepts only `http://127.0.0.1`, `http://[::1]` or `http://localhost` URLs. Store actual access tokens and provisioning secrets in iii's secrets worker and pass their `secret://NAME` references here.

The machine runs the rest, which the deployment provides:

- a Matrix homeserver (such as [Tuwunel](https://github.com/matrix-construct/tuwunel)) answering on loopback, federation off, registration closed, with one account for this worker;
- each network's mautrix bridge (bridgev2, such as [mautrix-whatsapp](https://github.com/mautrix/whatsapp)), its appservice registered with the homeserver, this worker's account its admin user, encryption off so messages reach the client-server API in plain text, its provisioning API on loopback with a shared secret, and split portals on (bridgev2's `split_portals: true`) for a network with more than one account, so each portal room names the login it belongs to. Without it a second account of the network is refused (below);
- the homeserver's access token and each bridge's shared secret in iii's secrets, readable by `messages-bridges`; the shared secret of a bridge that signs in in a browser (X) readable by `web-sessions` as well, which sends the tab's cookies to that bridge with it.

## Quickstart

1. Give the worker its environment (below) and start it beside `messages` and `connect`.
2. Sign WhatsApp in through connect's sign-in steps (below): a QR code to scan in WhatsApp's Linked devices, or a pairing code. Each scan that pairs adds an entry to the phone's Linked devices list, so scanning again for the same number (after a code expired, say) leaves an older entry behind: the one in use is the newest by "last active", and the older ones can be removed on the phone.
3. Then:

```sh
iii call messages::accounts::list
# { "accounts": [ { "id": "bridges:whatsapp:41790000009", "network": "WhatsApp", "status": "connected", … } ], "unanswered": [] }
iii call messages::chats::list '{"account":"bridges:whatsapp:41790000009"}'
```

## Configuration

Where the homeserver and bridges are, and which secrets hold their tokens, belong to the machine: they come from this worker's environment, never from a setting, since a setting could send a token elsewhere. Only loopback `http://` addresses are taken (`127.0.0.1`, `[::1]`, `localhost`); anything else stops the worker at start, saying why.

| Variable | What it is |
| --- | --- |
| `MESSAGES_BRIDGES_URL` | The homeserver, such as `http://127.0.0.1:6167` |
| `MESSAGES_BRIDGES_USER` | The worker's own Matrix account, such as `@iii:chats.example.org` |
| `MESSAGES_BRIDGES_TOKEN` | Where that account's access token is kept: `secret://NAME`, never the token |
| `MESSAGES_BRIDGES_NETWORKS` | Each bridge, space-separated, as `network\|provisioning-url\|secret://NAME`, such as `whatsapp\|http://127.0.0.1:29318\|secret://MAUTRIX_WHATSAPP_PROVISIONING`. `network` is the bridge's protocol id, as its portal rooms name it. A `NAME` here and in `MESSAGES_BRIDGES_TOKEN` starts with a letter or `_`, then up to 127 letters, digits, `_`, `.` or `-`, as web-sessions takes a hand-over's secret |
| `MESSAGES_HUB_WORKER` | The hub's worker name, when it is not `messages` |

Compose uses `default-messages-bridges` in its `default` namespace, or `<namespace>-messages-bridges` in another namespace, unless `config_name` is set. Outside Compose, the id defaults to `messages-bridges`; change the active id with `configuration::set`.

| Setting | Default | What it does |
| --- | --- | --- |
| `events` | `true` | Pass new messages on to `messages::on-message` |
| `syncSeconds` | `25` | How long one look's `/sync` waits at the homeserver for something new |
| `lookGapSeconds` | `1` | The least time from the start of one look to the start of the next, even when the homeserver answers at once |
| `retrySeconds` | `15` | How long to wait before retrying a held network, after a failed look, or while events are off |
| `mostWaiting` | `100` | How many new messages may wait to be passed on at once; past it each affected network keeps its earlier sync token |
| `raiseAttempts` | `5` | How many times a message may be passed on without knowing it arrived before it is given up as `gave_up` |
| `raisesPerLook` | `25` | How many waiting messages one look passes on at most |
| `mostAttachmentMegabytes` | `10` | The largest attachment handed over; the hub's own limit applies too |
| `stepWaitSeconds` | `20` | How long one sign-in step waits for the bridge before answering what is shown now again |
| `ownSignInHours` | `24` | How long a sign-in sent from the person's own browser waits to be used before it is deleted (1–168 hours). |
| `handOverHours` | `24` | How long to retry browser sign-in cleanup after a restart (5–168 hours). |
| `sweepMinutes` | `30` | How often sign-ins nobody finished in time are let go of (ending what each started, by its id) and the sweep finds logins no account keeps, which it never logs out; it also runs when the worker starts |
| `reportMinutes` | `60` | How often connect is told again how each kept account's login is, beside telling it at once when that changes |
| `logoutSeconds` | `10` | How long a logout at a bridge (`forget`, or ending a login a sign-in left) waits for its answer; one that takes longer is not a sign-out, and the account stays kept for a retry |
| `foundSeconds` | `5` | How long finding the logins no account keeps waits for each bridge's list; a slower bridge is named in `unchecked`, so the account check always answers |

## Signing in through connect

Each network whose bridge `MESSAGES_BRIDGES_NETWORKS` names and a module in `src/networks/` describes is a service of its own for connect, `messages-bridges-<network>` named for the network ("WhatsApp"), each a suite of its own, registered as `auth: { type: "worker_steps", kept: "on_machine", accounts: "several" }`: connect draws the steps, the session stays in the bridge's database on this machine, and connect keeps only the account's name and identity. A connect from before `worker_steps` answers the description as invalid input: the worker says so once, keeps serving everything else, and asks again every 10 minutes.

Connect alone calls the steps (`connect/worker-steps`; any other caller is `NotConnect`), each internal, never observable, denied to agents. Each names its row's `service`, which picks the network's bridge; a service with no bridge here is refused, and a sign-in answers only the row that started it:

- `messages-bridges::sign-in::step { service, account }` starts the bridge's login and answers `{ show: "qr", data, expires_at, sign_in_id }`, with `instead: { label, input: { use: "code" } }` when the network signs in with a pairing code too, which connect's page offers as a button. The same call with `sign_in_id` answers what is shown now, or the next QR code once the bridge rotates it (WhatsApp: the first lasts a minute, each next one 20 seconds), and `{ done: { id, name } }` once it is scanned: the login's id, and the person's own name for it, which connect shows beside the account: the number for WhatsApp (`+41…`), the @handle for X. Where the bridge does not say, `name` is the login's id.
- With `input: { use: "code" }`, the login is by pairing code instead: `{ ask: [{ name: "phone-number", kind: "phone" }] }`, then, with the number in `input`, `{ show: "code", code, expires_at }` to type into the phone.
- For a network that signs in in a browser (X), the first step answers `{ browser: { tab }, sign_in_id }`, a tab of iii's browser on the network's own sign-in page, which connect's page opens in iii's Browser panel. The same call with `sign_in_id` answers it again while the person signs in there, then the bridge's next step once the tab's cookies reached the bridge (X's PIN, as `ask`).
- A bridge that gives up, or refuses, is `{ refused: { why } }` in plain words; a bridge that does not answer is `StepUnavailable`.
- `messages-bridges::sign-in::available { service }` is what Connect asks each time its page reads the list. It returns `{ available: true }` or `{ available: false, why }` in plain words, and for X also `removing`, what removing an account may do in the person's own browser. A bridge must list its sign-in methods within 1.5 seconds. For X, a missing hand-over function, disconnected browser, unavailable route or missing site also prevents sign-in. The engine and web-sessions checks run alongside the bridge check. If one of those extra checks times out, it leaves availability unchanged.
- `messages-bridges::sign-in::cancel { service, account, sign_in_id }` stops a login in progress at the bridge; `messages-bridges::sign-in::forget { service, account }` logs the account's login out at its bridge, which deletes the session. A logout the bridge refuses, or does not answer within `logoutSeconds` (10 by default), is not a sign-out: `forget` fails with `StepUnavailable` and the account stays kept, so a retry can still end it. A 404 counts as signed out already only when the bridge's own list of logins (`/whoami`) no longer shows the login: mautrix answers 404 for a route it does not know too. Until the bridge answers, the account stays kept.

A bridgev2 field is asked as `password` (a password or a token), `code` (a two-factor code), `phone` (a phone number) or `text`; a network's module may draw one of its fields otherwise. A choice (bridgev2's `select`) is asked as text, its choices named in the label, since connect's asked fields have no kind for a choice; an answer that is none of them is asked again. A network's module may refuse a field before it is shown (`refuseField`). A login that needs a browser (cookies, a webview) is refused in plain words, unless its network's module declares `browserSignIn`: then its cookies step is handed over at web-sessions (below, for X). Whenever a sign-in ends without done (a refusal, a step connect cannot draw, a refused field), its login is stopped at the bridge first and the sign-in is forgotten: a later step of it answers `this sign-in ended; start again` and reaches the bridge no more.

What the person types goes into one request to the bridge and nowhere else: never a log, a wide event or iii's state. Once done, the worker keeps which login the account is (network and login id) in iii's state, scope `messages-bridges-accounts`, key `<service>/<account>`, so `forget` can log it out. `<account>` is connect's id for the account, the name the person typed before its first step, which connect never changes: renaming an account changes only the name connect shows. Records of the per-network claim from before a network kept several accounts (scope `messages-bridges-networks`) may still be in iii's state; nothing reads or writes that scope.

A live login is never replaced. The line between what the worker ends and what it leaves is whether one of its own sign-ins started the login and abandoned it: **a login a sign-in started and then abandoned is ended by its id, in the same flow that abandons it; anything else no account keeps is found and reported, never ended.** Nothing of a sign-in is kept in iii's state but a browser sign-in's hand-over (below): the id is the one the completed step or the background wait holds in the worker's memory.

- A network keeps several accounts here, each one of connect's names and each its own login at the bridge (two WhatsApp numbers, say). Each is listed, read, written and raises its own messages, and each has its own line (`kept_at`, below).
- A login another name already keeps is refused at done, in plain words naming that account by the name the person gave it, and saying what became of it. That is the same phone signed in under a second name, or two names finishing a sign-in of the same phone at once (keeps run one at a time under the bridge's lock, so the second sees the first). It is the same login, so it is left as it is: never logged out, kept by the name that had it. But the number is known only once the phone has linked the new device (mautrix-whatsapp v0.2611.0 `pkg/connector/login.go` L406-424), and by then bridgev2 has already reused that login for it: disconnected its client and put the new device's session in its place (mautrix-go v0.33.0 `bridgev2/userlogin.go` L195-262). So the refusal says so: "That WhatsApp number is already connected here as work. It now runs on the device you just linked. In WhatsApp on your phone, open Linked devices and remove the older of the two entries for this server." The account keeps working, on the new device; the one linked before is no longer used, and the person removes it on the phone, the older of the two entries with this server's device name. For X, "That X account is already connected here as work. It goes on with the sign-in you just made, in place of the one before." (mautrix-twitter v0.2609.0 `pkg/connector/login.go` L1648-1669 reuses the login the same way).
- A second account of a network is refused while any of that network's rooms names no receiver, because the bridge would send into such a room from whichever of the logins it finds first (below, Chats): "This server is not set up for a second WhatsApp number yet." (for X, "… a second X account yet."). It is asked at the first step, where it is the only request beside the bridge's list of logins, and again under the bridge's lock as the login is kept, since another sign-in may have been kept meanwhile; refused there, the login the sign-in made is ended by its id. "A second account" means the bridge lists a login other than the one this name keeps (one it is signing in again) and the one being kept: kept by another name or by none (a scan not yet done, a logout that failed, a lost record). The worker learns which rooms name no receiver from the homeserver: each portal's bridge info (`m.bridge`) as the bridge writes it, `channel["fi.mau.receiver"]` left out when the portal has none (mautrix-go v0.33.0 `event/state.go` L253, `bridgev2/portal.go` L4638-4650). Turning split portals on at the bridge is what lifts it; `account::check` reports the rooms meanwhile.
- A sign-in for a name whose login is live is refused at its first step too: the bridge's own report of its logins (`/whoami`, the only request made, which starts nothing) shows it connected, connecting or in any state but needing the person. One whose login needs the person (logged out, bad credentials) or that the bridge no longer has may sign in again.
- At done, the worker checks the login is still listed and does not need a new sign-in. If the person removed the same login while another name was signing in, that second name cannot finish with a login that has ended. The list comes from mautrix-go v0.33.0 `bridgev2/matrix/provisioning.go:342-375`.
- A room without a receiver has no way to separate two accounts' histories. As long as such rooms exist, the worker refuses a different login even when the phone removed the first login. Before forgetting or replacing a login it records a SHA-256 digest of the network and login in iii's state under `messages-bridges-unbound`, keyed by network. This survives removal and restart. Someone who can guess a phone number can check it against that digest. A receiver in the room takes precedence. Run with split portals and check that existing rooms actually name their receivers before changing accounts.
- At done, the new login is kept by compare-and-set on what the name had when the sign-in started. If a login was kept for the name meanwhile (another sign-in of it finished first), this one is refused and its login ended by its id. A login it replaces must still need the person. It is logged out first only while no other sign-in is at the bridge and no other name keeps it; otherwise, or when that logout gets no answer, it is left at the bridge, found, and the keep goes on.
- These flows end the login a sign-in started, by its id, before they answer: a cancel; a code asked for in place of the QR; a sign-in nobody finished in 30 minutes (let go of at the next step, or at the next sweep); a keep that fails or is refused. When connect refuses who a finished sign-in was, it calls `forget` for the name, which ends that login the same way. Letting go of a sign-in stops its process at the bridge, then waits up to 5 seconds for the bridge to answer its background wait, which notes a login the bridge finished as soon as the answer comes, even when it is let go of at that moment.
- Each bridge serializes every in-flow logout attempt, keep, `forget` and write in the worker's memory, so two names of one login forgotten at once are forgotten one after the other and the second ends the login. Inside it, a logout goes ahead only while no other sign-in is at that bridge at all (running, ending, keeping, or with a wait or a submit outstanding) and no name keeps the login, read again at that moment: the same phone signing in again comes back under the same id, and a login left found is the safe side. A sign-in stays in memory, as ending, until its flow has settled.
- A logout the bridge does not answer is tried twice more, half a second apart, within the flow, each try under the lock and checked again. Then, or when another sign-in is at the bridge, the login is left at the bridge, and found.
- The sweep runs when the worker starts and every `sweepMinutes`. It logs nothing out. It finds the logins at the bridges that no name keeps and no sign-in in memory holds. Before it, the sign-ins nobody finished in time are let go of, as above.
- A found login is never ended, whether the first sweep finds it or the hundredth. It is one made some other way; a kept name's login whose record was lost from iii's state; one a sign-in did not log out (its logout got no answer, or another sign-in was at the bridge); a login a replace at done left; one the bridge finished after a stop it never answered, when the scan came after the 5-second wait; one a submit finished at the bridge whose answer was lost on the way back; or one left by a worker that stopped mid-sign-in. `messages-bridges::account::check` lists each found login with its network and identity (below), and the sweep's log gives their count alone; removing one is for the person.
- Run one instance of messages-bridges per engine. Two instances sharing state would each cancel the other’s live browser sign-ins during cleanup.
- When another of connect's names keeps the same login (two names kept for one login before done refused a login another name keeps), `forget` drops only that name and leaves the login to the account that has it. Otherwise `forget` ends that name's login alone: the network's other accounts stay kept and signed in.

A QR code goes to connect as the bridge gave it, with the code flow offered beside it (`instead`) wherever the network has one. Connect checks it against what its page draws (`MOST_QR_BYTES`, 331 bytes of UTF-8): one too long takes `instead` when there is one, or is refused in connect's own words.

### Signal

Add `signal|http://127.0.0.1:29328|secret://MAUTRIX_SIGNAL_PROVISIONING` to `MESSAGES_BRIDGES_NETWORKS` with the local provisioning address and secret reference. The [mautrix-signal v0.2612.0](https://github.com/mautrix/signal/tree/v0.2612.0) image is `dock.mau.dev/mautrix/signal:v26.12@sha256:53ceb6e558d5385c6ad7462b5918d13bedc0957925f7d918d935ef41f29a0928` (multi-platform manifest).

Set `bridge.split_portals: true` **before the first start**. Signal [sets the receiver on group rooms only in split mode](https://github.com/mautrix/signal/blob/v0.2612.0/pkg/connector/id.go#L30-L45). Check that every room names its login in `m.bridge` under `channel["fi.mau.receiver"]`. A room without a receiver blocks a second account. With only one login, the shared account and history checks above apply. Enabling the setting later does not establish ownership of existing rooms.

Connect shows **Signal** (`messages-bridges-signal`) and accepts several accounts. In Signal on the phone, open **Settings → Linked devices** and scan the QR. [QR is the only sign-in method](https://github.com/mautrix/signal/blob/v0.2612.0/pkg/connector/login.go#L40-L52). The bridge [refreshes it every 45 seconds and stops after 20 unscanned codes](https://github.com/mautrix/signal/blob/v0.2612.0/pkg/connector/login.go#L210-L218). Start again if it expires. The hub names each account `bridges:signal:<account UUID>`. Connect shows the phone number or profile name when available, otherwise “Signal account”. A profile can [arrive after linking](https://github.com/mautrix/signal/blob/v0.2612.0/pkg/connector/handlesignal.go#L977-L984). Messages reads the current name when listing accounts.

Linking the same Signal account under a second name keeps the original name and switches it to the new device. The bridge [disconnects the old client](https://github.com/mautrix/go/blob/v0.34.0/bridgev2/userlogin.go#L234-L245), but the old device still occupies a slot. In Signal on your phone, open **Linked devices** and remove the older entry for this server.

#### Signal constraints

- Signal allows [five linked devices per account](https://support.signal.org/hc/en-us/articles/360007320551-Linked-Devices). Each link uses a slot. Remove an unused device in Signal if the list is full.
- Signal can require a CAPTCHA when starting a chat ([mautrix/signal#619](https://github.com/mautrix/signal/issues/619)). Use the Signal app for that step. Connect has no CAPTCHA prompt.
- A search of [upstream issue reports](https://github.com/mautrix/signal/issues?q=is%3Aissue%20banned) found no pattern of account bans for linking this bridge. That gives no guarantee against restrictions.
- The homeserver stores readable history. Signal’s end-to-end encryption ends at the linked device. Polls and stories use the Signal app.

### WhatsApp pairing

At the start of sign-in, check the local setup for a rejected credential or [missing login permission](https://github.com/mautrix/go/blob/v0.33.0/bridgev2/matrix/provisioning.go#L285-L301). When the person submits their number, the same `403 M_FORBIDDEN` can mean [WhatsApp denied the pairing request](https://github.com/mautrix/whatsapp/blob/v0.2611.0/pkg/connector/errors.go#L140-L155). Check Linked devices in WhatsApp. The [pairing step](https://github.com/mautrix/whatsapp/blob/v0.2611.0/pkg/connector/login.go#L221-L233) also returns [distinct errors with status 400](https://github.com/mautrix/whatsapp/blob/v0.2611.0/pkg/connector/login.go#L72-L86). Wait if WhatsApp is limiting requests. For a short or local number, enter the full number with its country code.

### X

For [mautrix-twitter](https://github.com/mautrix/twitter), use the network id `twitter` in `MESSAGES_BRIDGES_NETWORKS`. The hub names its accounts `bridges:twitter:<login>`. The Connect service and browser site both use `messages-bridges-twitter` so the bridge has its own session.

In the **web-sessions** worker's environment, add `"messages-bridges-twitter":"messages-bridges"` to the JSON object in `WEB_SESSIONS_SITE_OWNERS`. In `WEB_SESSIONS_HAND_OVER`, include the bridge's exact provisioning origin in the array for `messages-bridges`. The scheme, host and port must match. These settings reserve the site and limit where the hand-over can go. The worker registers the site (`messages-bridges-twitter`, on `https://x.com`) with web-sessions as it starts, when `MESSAGES_BRIDGES_NETWORKS` names a `twitter` bridge.

Connect opens [X’s sign-in page](https://github.com/mautrix/twitter/blob/v0.2609.0/pkg/connector/login.go#L462-L490) in iii’s Browser panel. When the tab reaches X’s home page, web-sessions sends the requested cookies straight to the bridge. Connect and messages-bridges receive no cookies this way. The hand-over takes a `secret://` reference. For direct requests, messages-bridges briefly holds the resolved provisioning secret.

#### Using a sign-in the person already has

X may refuse a new sign-in in a browser it does not know ("We've temporarily limited your login"). The worker can take over the sign-in of a browser where the person is already signed in instead. [mautrix-twitter's own guide](https://docs.mau.fi/bridges/go/twitter/authentication.html) hands over the same two cookies, but from a fresh sign-in in a private window; here the session stays in use in that browser. Store X's `auth_token` and `ct0` cookies in iii's secrets as `MESSAGES_BRIDGES_TWITTER_SIGN_IN`, with `messages-bridges` as the only consumer and a JSON object as the value:

```json
{ "auth_token": "…", "ct0": "…" }
```

Whoever runs the machine writes it from a file or a pipe, never on a command line. The next **Connect** or **Reconnect** on X's row finds it, submits the cookies the bridge asks for, opens no page of X's and asks for the X Chat PIN. With no such secret, X's page opens in iii's Browser panel as described above.

- **Kept until the account is connected.** The worker deletes the secret once the sign-in is done, when X no longer accepts the cookies or has suspended the account, or when a cookie is missing. It stays when the PIN prompt was closed, when X holds sign-ins back or wants the account checked first, or when the bridge did not answer, so the next try can use it. One nobody used is deleted after `ownSignInHours`. To delete it sooner, call `secrets::delete` with its name. That is also the way out for one written without `messages-bridges` among its consumers: the row then says X's sign-in is not set up, and the sweep leaves the secret alone. A delete that fails is logged as a warning, and the sweep tries again after those hours.
- **In this worker's memory for one request.** On this path messages-bridges does hold the cookies, from reading the secret to submitting them to the bridge on loopback. They are in no answer, wide event, trace or state.
- **The same session as the browser's.** Signing out of X in that browser signs iii out too. Removing the X account in iii makes the bridge [ask X to sign that session out](https://github.com/mautrix/twitter/blob/v0.2609.0/pkg/twittermeow/client.go#L254-L257), so the browser may have to sign in again. The Remove dialog says so when this worker answers. The same happens when a sign-in finishes but the row does not keep it, for instance because the row's chats belong to a different X account. An X account already connected here under another name stays signed in.
- **X's rules.** X's [automation rules](https://help.x.com/en/rules-and-policies/x-automation) forbid automating X outside its API and it may suspend an account for it. That holds for either way of signing the bridge in.

#### The PIN

On the usual path, messages-bridges reads the [pending PIN step by transaction id](https://github.com/mautrix/go/blob/v0.31.0/bridgev2/matrix/provisioninglogin.go#L372-L380). Connect masks the existing X Chat PIN. If the person needs to create one, they do that in X. After a [wrong PIN](https://github.com/mautrix/twitter/blob/v0.2609.0/pkg/connector/login.go#L919-L939), the prompt shows the guesses left when X provides a count. If X Chat is locked, check it in X first.

The [PIN response](https://github.com/mautrix/twitter/blob/v0.2609.0/pkg/connector/login.go#L1694-L1701) supplies `complete.user_login_id` directly. If the cookies alone complete a login, web-sessions passes the id from that response instead. [Completion deletes the process](https://github.com/mautrix/go/blob/v0.31.0/bridgev2/matrix/provisioninglogin.go#L552-L560), so the worker never replays a completed step.

mautrix-twitter v0.2612.0 adds a script to its sign-in page that only [hides X's Google and Apple buttons](https://github.com/mautrix/twitter/blob/v0.2612.0/pkg/connector/login.go#L555-L585), and asks for the PIN as a password field. The worker takes both. It never runs the script: a step whose required fields are all cookies does not need it, and any other step with a script is refused.

#### How the sign-in can end

- A tab web-sessions could not open: "X's sign-in page could not be opened in iii's browser just now; try again." when iii's browser or the person's route did not open it, or web-sessions or the secrets worker did not answer; "X's browser sign-in is not set up on this machine yet." when trying again cannot help: the secret is missing, empty or forbidden, web-sessions does not know X's site, or refuses this worker the site or the bridge's address.
- A tab that ran out of time (web-sessions' `sign_in_minutes`, 15 by default): "The X sign-in in the browser wasn't seen to finish; start again." One the person closed, or that iii's browser lost, which web-sessions cannot tell apart: "The X sign-in tab was closed, or iii's browser stopped, before X finished signing in; start again." One that left X's home page as its cookies were read, or lacked one: "…ended before X had finished signing in". Cancelled: "…was stopped".
- X refusing the cookies, told by the HTTP status the bridge answered (mautrix-twitter's own error codes have dots, such as `FI.MAU.TWITTER.BAD_COOKIES`, and web-sessions passes on only a code without them): 401, the cookies not taken, says to sign in to X there again; 403 says the account may be locked or suspended; 429 to wait a few minutes; 410 that the sign-in ran out of time or was stopped; 502 and 503 to start again in a moment. These are the [X login errors in mautrix-twitter v0.2609.0, login.go:316–366](https://github.com/mautrix/twitter/blob/v0.2609.0/pkg/connector/login.go#L316-L366). A recognised setup error such as `M_FORBIDDEN` takes precedence.
- Direct requests use separate wording. Check the local sign-in setup for a rejected credential or missing permission. For [X Chat PIN errors, login.go:276–305](https://github.com/mautrix/twitter/blob/v0.2609.0/pkg/connector/login.go#L276-L305), a 400 can mean the PIN needs setting up in X or could not be verified. Check it in X. A 426 requires the operator to update mautrix-twitter. On a direct 429, 502 or 503, `http.ts` reports `BackendUnavailable` and the step returns `StepUnavailable`. If [the failed submission removed the login process, provisioninglogin.go:519–525](https://github.com/mautrix/go/blob/v0.31.0/bridgev2/matrix/provisioninglogin.go#L519-L525), retrying the step gets a generic refusal. Start a new sign-in after the outage or rate limit clears.
- A hand-over web-sessions no longer holds ends immediately. The person is asked to start again.

Cancelling, switching away or leaving a sign-in unfinished asks web-sessions to close the tab. The worker waits up to five seconds for a submission already in flight. It tries to log out a completed login by id when no account keeps it and no other sign-in is active there. A timeout or failed logout can leave a login behind. The sweep lists unclaimed logins as found.

The worker records the hand-over time, ids, network and cookies step in iii’s state. On restart and each sweep it retries cleanup for abandoned hand-overs and skips sign-ins still in memory. After `handOverHours` from the start (from the first sweep for older records with no timestamp), it drops the record without contacting web-sessions again.

A required field that the browser cannot supply ends the sign-in before a tab opens. An unsupported optional field is skipped. A step requiring a script, hidden page, custom user agent or URL pattern also ends before a tab opens.

The bridge holds the session and X Chat keys, and the local homeserver stores readable message history.

## Checking the worker's own account

`messages-bridges::account::check` tells whoever runs the machine whether the homeserver still accepts the token this worker holds. The token is a secret only this worker resolves, so a check from outside cannot use it; this function asks for it. It is internal and answers the command line alone: the caller the engine names `iii-cli:call`, which is how `iii call` (and `pnpm call`, which runs it) arrives at iii 0.28.0. Every other caller, another worker included, is refused before anything is read (`Refused`, 403, saying only that the command line alone may run it), since the answer names the logins found at the bridges and who they are. The contract says `callers: "any"` because `"app"` would refuse the command line; the handler does the refusing. agent-guard and `iii-permissions.yaml` deny it to agents as well. The name is a claim, as every worker name is: this keeps other workers out, not a process that registers as the CLI.

```sh
iii call messages-bridges::account::check
# { "user_id": "@iii:chats.example.org", "ok": true,
#   "found": { "count": 0, "logins": [], "unchecked": [] },
#   "shared_rooms": { "networks": [], "unchecked": [] } }
```

It runs Matrix `GET /_matrix/client/v3/account/whoami` with the worker's own token, resolved from iii's secrets as for every other request. `ok` is true only when the homeserver answered and named the account `MESSAGES_BRIDGES_USER` names; a token of another account answers that account with `ok: false`, and a token the homeserver refuses (401 or 403) answers `{ "user_id": null, "ok": false }`. A homeserver that does not answer, a token that cannot be read from iii's secrets, an answer that is not whoami's, or a worker that is not set up on this machine is `BackendUnavailable`, whose reason names only which of those it was: never the token, a header, the address or the homeserver's own words.

`shared_rooms` is apart from `ok` too: each network whose bridge lists more than one login while some of its portal rooms name no receiver, with how many logins and how many such rooms (`{ networks: [{ network, logins, rooms }], unchecked }`), counts only. Those rooms are no account's, and a further sign-in there is refused, until the bridge splits portals. `unchecked` names a network whose bridge, or the homeserver, did not answer within `foundSeconds`.

`found` is apart from `ok` and never changes it: `ok` says only whether the homeserver accepts the token. `found` lists the logins at the bridges that no account keeps and no sign-in in the worker's memory holds, each as `{ network, login, identity }`, where `identity` is who the bridge says the login is (its remote name, such as a phone number, else its id), with their `count`. `unchecked` names each network whose bridge, or iii's state, did not answer within `foundSeconds`, so it was not looked at. The token is checked first, so a bridge that stalls never keeps `ok` from coming back. The worker never ends a found login; removing one is for the person, from a page to come. Identities appear only in this answer: the function's wide event and the sweep's log carry the count alone, and failures never name a login.

## How it works: the model on Matrix

- **Accounts** are the bridges' logins (`GET /_matrix/provision/v3/whoami` per bridge) that an account signed in through connect keeps here: `<network>:<login id>`, with the bridge's state as `connected`, `connecting`, `needs_person` or `disconnected`, and `self` the person's own number or handle as the bridge names the login (`+41…` for WhatsApp, the @handle for X), which the hub's approval line names as the account a write is sent from. A login no account keeps (a found login) is never served: it is no account of the hub's, its chats are none, a message in them is never taken by a look or raised, a send to one is refused, and a call naming its account (a chats list or search narrowed to it, a person search, starting a chat, and the rest) is refused as an account this backend never gave out (404). It shows only in `messages-bridges::account::check`'s `found`. When iii's state cannot say which logins are kept, none is offered (the look ends with `accounts_unread` and takes nothing).
- **Connect is told how each kept account is** (`connect::accounts::report`), since connect cannot see the bridge: a login the bridge reports as needing the person (logged out, bad credentials), or no longer has, is not ok with `kind: "sign_in_again"`, and connect's row asks for a sign-in; any other state is ok. Each account is told once per change, seen by a status read (the hub's accounts list, and each sweep), and again every `reportMinutes`; never per message. A change is judged against what connect shows: a sign-in this worker finishes for the account makes connect show it connected, so a death after it is told at the next read; `forget` clears what connect was told, so the account is told afresh. A bridge that does not answer has nothing told of its accounts, so connect's row stays as it was. The report names the row's service and account and nothing of who the login is. One connect did not take is said once per change and told again on the next read.
- **Chats** are portal rooms: a room whose bridge info state event (`m.bridge`, or `uk.half-shot.bridge`) names its network, and, where the bridge splits portals per login, the login that holds it (`channel["fi.mau.receiver"]`). Into a room that names no login, bridgev2 sends from the first logged-in login of the worker's user it finds in that room, the preferred one first, then by login id (mautrix-go v0.33.0 `bridgev2/portal.go` L672-702, `database/userportal.go` L43-45; v0.31.0 `portal.go` L653-683), picked from the same logins the bridge's `/whoami` lists (`bridgev2/user.go` L173-177, `bridgev2/matrix/provisioning.go` L342-375). So such a room is a kept login's only while the bridge itself lists exactly one login for the network, and that one is kept; while it lists more, kept or not (a scan not yet done, a logout that failed), any of them could send, so the room is no chat of any account: neither listed, read, written nor raised. The sole listed login must also be the only one kept here for this network and match any saved history binding. Run the bridges with split portals for several accounts. Any other room (the bridge bot's management room) is no chat. Direct or group from the bridge info's room type; title from `m.room.name`, else the other members' names. Chats come from one filtered `/sync`; Matrix keeps no archive or low-priority inbox for them.
- **Messages** are `m.room.message` and `m.sticker` events: text, notices, images, video, audio and voice, files, locations. An edit (`m.replace`) changes the message it replaces; reactions (`m.reaction`) are put on what they react to; a redacted message is deleted, with nothing of it left. `from_me` is a message from the worker's own account or from the login's own ghost (sent from the person's phone).
- **Attachments** are fetched again from the message that holds them, through the homeserver's authenticated media API, and handed to the hub as bytes, which it puts into iii's storage for its caller.
- **Which account writes.** The hub supplies the native account id it checked. The worker checks the current receiver, kept account and login list again under the same lock as the write. It repeats the check after uploads and before each redaction. A room without a receiver refuses writes during sign-in. A new scan cannot start during dispatch. These checks end at the homeserver request. The worker cannot lock changes made outside it or control when the bridge handles an accepted event (mautrix-go v0.33.0 `bridgev2/portal.go:672-702`, v0.31.0 `bridgev2/portal.go:653-683`).
- **Writes** go into the portal room as the worker's account, which the bridge passes on as the signed-in login: sending text, a file (uploaded to the media store first, the text its caption) or a reply; editing (`m.replace`); unsending (a redaction); reacting and taking a reaction away; marking read (read markers, sent on as a receipt).

| What a person does | Function | WhatsApp here |
| --- | --- | --- |
| See their accounts, chats, a chat, its history, one message | `messages::accounts::list`, `::chats::list`, `::chats::get`, `messages::list`, `messages::get` | API |
| Search messages for words | `messages::search` | API (words only) |
| Send text, a file, or reply | `messages::send` | API |
| Edit, unsend, react, mark read | `messages::edit`, `::delete`, `::react`, `::chats::mark-read` | API |
| Find someone to write to | `messages::people::search` | API |
| Open a photo, voice note or file | `messages::attachments::get` | API |
| Be told of a new message | `messages::on-message` (`new`) | API |
| Unsend for themselves only | `messages::delete` with `for_everyone: false` | route |
| Archive, mute, pin a chat, mark unread, rename a group, start a chat, make a group, add or remove people, leave, block, show typing, pin a message, polls, profile, calls, share a location, forward, admins, report | the functions of those rows | route |
| Post a story | `messages::stories::post` | — |

"route" answers `NotSupported` with `needs another route: the network's own app does it; this backend does not carry it`; "—" answers `not possible`.

## What a read hands over

Every read answers with other people's words, names and Matrix ids; people search answers their phone numbers. Whatever may call `messages::*` reads them: decide which agents may. The worker keeps them out of traces (`iii-effect/private`) and out of wide events, which carry counts, networks and codes only.

## Where things are kept

- Each network's session: on this machine, in the bridge's database.
- Message history: in plain text in the homeserver's database, since bridge encryption is off. The processes that read it are the homeserver, each bridge, and this worker; agents see only what `messages::*` reads return.
- This worker holds no session: only the homeserver's access token and each bridge's shared secret, read from iii's secrets for each request, never kept, logged or returned.

## New messages

The worker calls `messages-bridges::events::look` with `only: "main"` for a `/sync` long-poll (filtered to message events) from the homeserver's token where the last look got to, waiting up to `syncSeconds`. The next look starts no sooner than `lookGapSeconds` after this one started, so a homeserver that answers at once is never asked in a loop. After the poll, the worker reads current room information and kept accounts again. A room without a receiver needs a single eligible login. An unreadable, empty, ambiguous or mismatched list holds that network's earlier sync token (`logins_unread`). Other networks advance. A separate timer calls the same function with `only: "held"` when a network is due. Each distinct due token is read without waiting, only for its affected networks. A hold stores its next retry time with its token. Retries wait at least `retrySeconds` even when traffic is busy and can run during a quiet long poll without shortening it. If the main token advances during recovery, the worker keeps the recovered network's position until it catches up. A failed room snapshot leaves the previous record in place. Each new message in a portal room, not an edit, not from the bridge bot, is handed to `messages::backends::deliver` through the engine with ids only (`event_id` `new/<room>/<event>`), and the hub raises `messages::on-message`. Edits and redactions are not passed on; `messages::list` shows them.

What a sign-in does to new messages:

- As an account signs in, its bridge copies each chat's recent history into the homeserver (backfill), where the hub's reads (`messages::list`, `::chats::list`) find it.
- Only messages sent from the sign-in on are raised as new. The keep records when it signed in (`kept_at`, beside its login in scope `messages-bridges-accounts`), and a look passes over anything in that account's rooms sent before then. It doesn't wait and isn't given up, and the token moves past it. The look counts what it passed over in `older`, a count only.
- While the account stays kept, a sign-in again that keeps the same login (a login that needed the person, signed in anew) keeps the earlier `kept_at`, so messages sent while it needed the person that no look has taken yet (a look that was failing meanwhile, say) are still raised. A sign-in as another login for the name brings history of its own, and draws a new line at that sign-in. Removing the account (`forget`) deletes its record, so a later sign-in, even of the same login, draws a new line at that sign-in.
- An account kept before keep times were recorded has no `kept_at`. It gets its line at the first look that sees it without one: the time taken before that look's sync, so a message arriving while it waits is raised, written into its record by compare-and-set only while the record still has none, so an existing `kept_at` is never moved. If the write fails, the look uses that time for its pass and tries again with the same time on the next. From then on it is like any other account: a later backfill of older history is passed over, and a restart loses nothing. The known cost: on the one start where such an account first gets its line, messages sent while the worker was down before that start are passed over, once.
- The line is a stored time (or, for that first look, the time taken before its sync), never when a look's answer came back, so nothing is passed over for how long a look waited.

It follows the events rule of [`watching`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching#adding-a-service): the token, what waits and each event's attempts live in iii's state (scope `messages-bridges`, key `events`), so a restart neither raises again what was recorded nor loses its place; the first look is the starting point (where the homeserver's token is now) and raises nothing. Each try is claimed by compare-and-set immediately before its raise. An event the engine refused gets its try back; one that may have landed keeps it, and after `raiseAttempts` it is given up and reported as `gave_up`. Past `mostWaiting`, each affected network keeps its earlier token (`full`). A limited timeline (the worker requests up to 100 messages per room) returns `cut_short` and warns the operator on the look's wide event that older events may have been lost. Check the chat history for gaps. Holding an old token cannot recover events omitted from a limited response. A login hold by itself keeps the normal gap between looks so other networks can continue. Other failures wait `retrySeconds`. Events are **recorded once and delivered at least once**: an observer deduplicates on `event_id`.

## Adding a network

A network's bridge serves its chats as soon as `MESSAGES_BRIDGES_NETWORKS` names it. A module `src/networks/<network>.ts`, listed in `src/networks/index.ts`, gives it a row on connect's page and its own choices: its row's name, which login flow a sign-in uses, how its asked fields are drawn, how long its codes last, what its own app does that this backend does not carry, its ghosts' names, and, for a network that signs in in a browser, the site web-sessions keeps for it (`browserSignIn`: its id, origins, pages, and the page it shows signed in).

## Answering only the hub

Every backend function refuses a call that does not come from the `messages` hub, by the engine's name for the calling worker: its handler's first statement is `yield* fromHub("bridges")`, before anything reaches the homeserver. A write others see is a send approved at the hub (`approvedBy`), so it asks nobody again. agent-guard denies agents every `messages-*` backend function and sign-in step by default, and `iii-permissions.yaml` denies each.
