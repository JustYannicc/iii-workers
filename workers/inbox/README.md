# inbox

Ask a person a question from an automation. The Inbox page in the iii console puts it beside the questions and pending calls in the harness's Needs-you index. The person can answer questions there and open a call in its original conversation. On a page of its own, off by default, they can read a held call whole and allow or deny it from a phone.

## Install

```sh
iii call compose::add worker=inbox
```

Run with persistent `state` supporting durable private compare-and-set, `cron`, and [notify](https://github.com/JustYannicc/iii-workers/tree/main/workers/notify) configured with the person's own chat. For session items the harness must provide `harness::needs-you::list`. The page reports when that index is unavailable.

Install under the name `inbox`. On every start Inbox claims both private scopes from the stock state worker and checks that it returned all three accessors for that name. An alternate `III_WORKER_NAME` prevents startup, even if a previous installation already registered the accessors.

## Quickstart

Configure access first. From an authorized automation worker, use a stable request id and save the returned id.

```ts
const item =
  yield *
  call(ask, {
    requestId: "draft-7",
    title: "Which draft should I keep?",
    choices: ["First", "Last"],
  });
```

Import `call` from `iii-effect` and `ask` from `inbox/contracts`. Omit `choices` for text. A longer `body` and a deadline `expiresAt` in Unix milliseconds are optional. Open Inbox from an authorized console connection and submit an answer. The asking worker can read the result with `inbox::get`.

## Configuration

Access is closed by default. **Only grant access where the engine listener authenticates each caller and binds it to a unique connection name.** A client can choose its own name on an unrestricted engine. Leave the grants empty there. Give only Inbox access to its internal state functions. Restrict direct access to the harness, the gate, observers and traces separately.

Set these environment variables on the worker at startup. Each takes a comma-separated list of exact connection names. Wildcards grant nothing.

| Variable | Access |
| --- | --- |
| `INBOX_OWNERS` | Raise questions and list, read or claim only the questions this worker asked. Keep its name stable across retries. |
| `INBOX_READERS` | List all questions, answers and session items with `scope: "all"`. The console page requests this scope. |
| `INBOX_ANSWERERS` | Answer from an app connection that is also a reader. This grants access to ordinary questions across the whole queue. |

| Setting | Default | What it does |
| --- | --- | --- |
| `questionMessages` | `true` | Sends a message when an agent or an automation asks a question. Off: questions wait in Inbox without one. Turned on again, it sends one for each question still open. Requests for approval always send one, and so does an item whose details Inbox cannot read or show, an expired agent question among them, since it may be a held call. |

Change it on the Inbox page's settings, or with `configuration::set` on the entry `inbox` (in Compose `default-inbox`).

Notifications use the destination configured for `notify::send`. Each message says that something waits, without copying question text or call arguments to chat. For a held call it carries a link to the [decision page](#deciding-a-held-call) when that page is on. When nothing was sent for certain (no destination, or more messages than the pace allows), Inbox tries again about once a minute while the item is open. An uncertain send is never repeated.

## Functions

| Function | Use |
| --- | --- |
| `inbox::raise` | Save a question. The same worker and request id return the same item. A different question under that id fails with `conflict`. |
| `inbox::list` | List your own questions by default. Set `includeClosed` for outcomes. Only `scope: "all"` reads the harness. There, `stockAvailable: false` means the list may be incomplete. |
| `inbox::get` | Read your own automation question and its outcome by id. Another owner's id returns `missing`. |
| `inbox::answer` | Submit the page's replies to an open question. The first valid answer wins. A late or repeated answer fails. |
| `inbox::take` | Claim an outcome once as the worker that asked. Only a successful claim authorizes the next step of that automation. |
| `inbox::refresh` | Internal observer of `harness::on-needs-you`. |

Each minute a cron job records expirations and recovers pending events and notifications. A question stays open until answered or its deadline passes. Inbox checks the deadline after reading the question, at answer acceptance. An answer checked at or after the deadline fails. An earlier valid answer can finish writing after the deadline if its compare-and-set wins against expiry. The state worker stores questions and delivery receipts in the private scopes `inbox.questions` and `inbox.delivery`. Both outlive a restart. Outcomes stay available even if the asker is offline. A claim never removes the answer. If a claim's response is lost, check the destination before acting. Use the item id as its idempotency key. Inbox cannot confirm what happened in another system.

### Automation requests

The intended upstream home for `inbox::raise` is a keyed `approval::request` in [approval-gate](https://github.com/iii-hq/workers/tree/main/approval-gate). Stock iii does not offer that function today. The worker name and `requestId` identify a question across attempts. Keep its title, body, choices and deadline stable. A flow can use its question key as `requestId`, keep the returned id and claim the outcome when it can resume. An answer to a question never releases a call or replaces an approval receipt: questions and held calls are kept apart, and nothing in Inbox but the [decision page](#deciding-a-held-call) decides a held call.

### Session items

`harness::needs-you::list` supplies session items. Inbox answers ordinary model questions through `harness::ask::answer`. When `acp-client` opens a question or permission card, it appears through the same index. Open the original conversation for the card's controls. An expired question that still blocks the session stays in the waiting list with a chat link. If a detail lookup fails, other items remain available and the page warns that the list is incomplete. A failed relay stays visible there and in Inbox.

For a pending call, use the session and call ID shown in Inbox to match the record in your configured approval client. On engines that restrict decisions to the command line, use the existing approval helper to retrieve the current request and check its namespace and arguments before deciding. The chat link provides context. The console page shows a redacted excerpt, never releases or edits the call, and cannot supply the rule or reason omitted by the stock gate.

An MCP endpoint that refuses a call without parking a harness turn creates no pending item. A client that needs a decision must hand the action to a supported harness session and follow that session's result. Retrying the refused call or asking an Inbox question cannot create an approval.

## Deciding a held call

An agent's call that waits in approval-gate can be decided on a page Inbox serves itself: what it would do, who asks, the account, every value it would send, **Deny** and **Allow once**, and for the functions the gate names for it **Allow in this chat from now on**. It needs an approval-gate that knows one-call deciders (`--call-decider`), a private Tailscale Serve and these variables. A wrong value stops the start.

| Variable | Value |
| --- | --- |
| `INBOX_DECIDE_LOGIN` | The one Tailscale login the page answers. Unset: the page is off. |
| `INBOX_DECIDE_DEVICES` | The tailnet addresses of the devices that may decide, separated by commas: a phone, not a computer on which programs or agents run. Give a device's IPv4 and IPv6 address. |
| `INBOX_DECIDE_SOCKET` | The Unix socket the page listens on, such as `inbox-decide/page.sock`. Its folder must belong to this worker's user and be closed to everyone else, and nobody but that user and root may be able to replace it or a folder above it. In a user namespace that has no number for root (systemd makes one for a user's service with `BindReadOnlyPaths=`, for example), the worker cannot tell root's folders from another user's: it takes those from `/` down to the first folder of its own user for root's, so check from outside that they are. An absolute link below that folder is refused there. The worker makes the folder when it is missing, and does not start when any of this is not so. |
| `INBOX_DECIDE_URL` | Its public origin, such as `https://host.example.org:8765`. Give it a port of its own: another page on the same origin could answer for the person. |
| `INBOX_DECIDE_KEY_FILE` | An Ed25519 private key in PKCS#8 PEM, readable by this worker alone. Start the gate with `--call-decider inbox=<file>`, the file holding its public half as an OpenSSH line. |

Hand the page a whole HTTPS port of Tailscale Serve, as root (up to Tailscale 1.104 also as an operator who may run `sudo tailscale`): `tailscale serve --bg --https=8765 unix:<absolute path of the socket>`. While such an entry exists, every other change to Serve needs the same rights. Never use Funnel.

- **No function decides.** The page is not reached through the engine, so an agent, a worker or a page in the console has nothing to call. The gate takes a decision under this worker's name only with a signature by its key, over a challenge for exactly that call.
- **Who gets in.** The page listens on a Unix socket that only this worker's user and root can open, and Tailscale runs as root: no other user of the machine can write the login headers itself. The login Tailscale Serve sets must be the person's, and the address one of `INBOX_DECIDE_DEVICES` and not this machine's: every program on a device has the login of its user, so an agent on their computer would have it too. A decision must be posted by the page itself, over its HTTPS origin, with the one-time token of that showing, within ten minutes. A second tap decides nothing more and is told what the first did.
- **What an Allow covers.** One call, with exactly the values shown, once. The gate itself refuses it for anything else.
- **Allow in this chat from now on.** This call, and every later call of the same function in the same chat, whatever it would send. The page says so above the button. It is offered only for functions the gate was started with, each named whole (`--call-decider-always <function id>`; keep each in the gate's `always_ask` too, so that every other call of it does ask), only on a call shown whole, and never for one the gate asks about each time; the gate checks all of it again and wants a signature over exactly this answer. It gives no approval receipt, so a function that spends or sends in the person's name still refuses without an answer of its own. The gate keeps these in memory: **its restart ends them all**.
- **What runs without asking.** `/decide` lists what counts now: the function, how long ago it was allowed, the chat's title, and **Take back**, after which the next call asks again. A call that already started is not stopped, and a Deny ends no such approval. A function approved a second time in the same chat, from a terminal say, is listed twice.
- **When the call asks something else by now.** An allowed call can come back under the same link and ask for a folder. The page always shows what is asked now, and says when that is access to a folder. Before it sends an answer, a Deny too, it reads the call again: if it is no longer what the open page showed, or was allowed meanwhile, nothing is sent and the page shows what is asked now, with a link to answer it. The new question also sends a message of its own. Between that look and the gate's own there is a moment in which a Deny, which the gate ties to no contents, could reach a newer question; it runs nothing.
- **When there is no Allow.** The page says why and offers only **Deny** when a value is hidden or looks like a credential, the call is too long or too deep to show, a number cannot be shown exactly, the gate has no copy of the call that matches its record, the call asks for a folder, or something changed its record since it was asked. Characters that cannot be seen or that reorder text are written out, as `[U+202E]`, so what they hide can be read and allowed. Credentials inside a text are found by their usual shapes, which cannot catch every one.
- **When the outcome is not known.** If no clear answer comes back, the page says that the call may have run, and nothing repeats it.

**Limits.** Anyone holding the person's unlocked phone can allow a call, and so can any program on a listed device. So can a program on this machine that runs as root or as this worker's user, which can read the key. A check of the person on their device, such as a passkey the gate verifies, would close all but root on the gate's own machine.

## Events

`inbox::on-raised` reports a new automation question and `inbox::on-settled` an answer or expiry. Both carry only `id` and `event_id`. Delivery is at least once while observed. Publishers share a lease and recheck the receipt before raising an event. A crash before the receipt is saved or a lease expiring during publication can repeat the same event id. Deduplicate by `event_id` and read current state with `inbox::get`. After downtime check outstanding ids directly. For session changes observe `harness::on-needs-you`.

## Permissions

The default agent guard denies the entire Inbox namespace. The app caller check on `inbox::answer` keeps harness agents out, but proves neither which page made the call nor who is using it. Every page sharing an authorized connection has the same access. Missing or ungranted caller names are refused with `forbidden`. Never grant shared agent gateways a worker's identity. A name in a request or its metadata grants nothing.
