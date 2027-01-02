# notify

One way to tell the person something, whatever calls it: an approval waiting, an alert, an enrolment that opened. `notify::send` takes a title, a body, how urgent it is, a link that opens the thing and choices, and delivers it as a message in a chat named as the person's own that they already read (Message yourself on WhatsApp, Note to Self on Signal, Saved Messages on Telegram), through `messages::notes::send` of [`messages`](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages). It reaches nobody but the person, so it needs no approval: a worker, a schedule or an agent may call it unattended.

## Install

```sh
iii call compose::add worker=notify worker=messages worker=messages-bridges worker=connect
```

Follow the [bridge setup instructions](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages-bridges#install) and sign in to a network with a chat that holds only you.

## Quickstart

Whoever runs the engine names the person's own chat once, in the `messages` hub's environment (`messages::chats::own-candidates` proposes some):

```sh
MESSAGES_OWN_CHATS='bridges:!abc:example.org'
```

Then, with `messages` started with it:

```sh
iii call notify::send title='Approval waiting' body='A payment of 20 francs waits for you.' urgency=urgent
# { "chat": "bridges:!abc:example.org", "message": "pending-1" }
```

## Configuration

Chat is the default. `messages::notes::send` delivers to the first chat named in `MESSAGES_OWN_CHATS` of the [`messages` hub](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages#configuration) that holds only the person when it is sent: one place, set by whoever runs the engine, never by a setting any caller could change.

## Private device alerts

Set `NOTIFY_BACKEND=ntfy` with `INBOX_DECIDE_URL` as Inbox’s HTTPS origin. The device worker refuses to start without a valid origin. Every notice then goes to the device, and no chat is needed or tried, also when the device fails. Reserve one private topic for the recipient and require authenticated worker registration. Only Inbox, disk-warning, Luma, certificate-renewal, the gateway, Connect, Google Cloud, Gmail, 1Password, CloakBrowser and `apps` may submit notices through `notify::send`. A call an agent or an automation’s step makes itself comes from the harness and is refused. The sender cannot choose a destination.

A device shows the title and the body alone, on a locked screen too, so a notice says there which service it is about and what to do. Whose account it is, and why, goes into `details`. Those, the `link` and the `actions` stay in iii. Of what `onepassword` sends, which names a website the person has a login for, a device says only “1Password has something for you”; `notify::notices` has it whole. Only these open from the device: Inbox’s link to a decision, at `INBOX_DECIDE_URL`, its link to a chat or to the console itself, at `NOTIFY_CONSOLE_URL`, a [chat’s](#chats) own link and the console start page for [notifications](#notifications). In any other notice notify replaces an address with “(address in iii)” and shortens what is too long, since a warning is worth more than its last words. An agent may have written what `apps` sends. So each of its titles starts with “Automation”, and in what it sends anything that may be read as an address is replaced too.

Each notice needs a stable `deliveryId`. Send the same one again when no answer came: a notice is never sent twice under it. Only `apps` may leave it out: notify then makes a new one for each call, answers as soon as the notice is safely queued, and sends it itself.

notify keeps each notice whole, but for Inbox’s own, until the worker that told it takes it back with `notify::withdraw`, or for 14 days. `notify::notices` lists them for the `inbox` worker alone, with what became of each on the device: `sent` to the service, `waiting` for another try, `unsure` whether it arrived, or `failed` after a day of refusals. The list holds the newest 100, of `apps` the newest 30, and says how many it leaves out. So a notice that never reached the device still shows in one place, and nobody has to send it again.

The operator supplies a private local publisher. Set `NOTIFY_NTFY_SOCKET` to its Unix stream socket and `NOTIFY_NTFY_GENERATION_FILE` to a file with 32 lowercase hex characters renewed whenever the relay starts. Both paths may start with `%t/` for the user runtime directory. Restrict access to the trusted service account. The publisher holds the write-only credential and sends only to its fixed topic. The phone has read access only.

Each connection carries one newline-terminated JSON object with `title`, `message`, numeric `priority` and optional `click`. Answer with one JSON line, either `{"kind":"accepted","receipt":"0123456789ab"}` using the relay's message ID or `{"kind":"refused"}` only when nothing was sent. Every other answer or lost response means delivery is unknown.

A durable reservation prevents duplicate dispatch across restarts. Service acceptance does not confirm the phone rang. Only definite refusals are eligible for retry. Cron retries ordinary notices for up to a day. Inbox alone may retry its refused notices after checking they still wait. A crash during dispatch can lose a notice. Unconfirmed attempts are never sent again automatically. `notify::status` counts unknown attempts for two days from the first attempt, expired notices for a day after expiry and Inbox refusals for a day after the last retry time. Disappearing from the display never authorizes a resend. Only receipts for [chats](#chats) and [notifications](#notifications) expire automatically. Monitor state growth and keep the state store private.

`notify::status` says in `device` whether notices go to the device. It is false while they go to personal chat, so a producer that must never use chat reads it before sending. Read `notify::status` on opening and reconnecting. Observe the private `notify::on-status-change` event for a snapshot on the first observed update and then on changes. It carries only `pending`, `retrying`, `unknown`, `expired` and `storageFailure`. Updates can coalesce. Only the `retrying` subset of pending notices is retried automatically by notify. Expired notices went unsent for a day and retries stopped. A storage failure means iii had trouble saving or checking alerts. Counts may be incomplete. Check Inbox. A healthy sweep clears the warning.

`notify/inbox-ids` holds the formula of Inbox's delivery IDs. Inbox sends with it. A function of notify that also tells the person of held calls takes `heldCallDeliveryIds` from there to look up whether Inbox already told of one, in the receipts kept for `inbox`. There are receipts on the device route only, so on the chat route the answer is always no. Another worker cannot ask that: `notify::delivery` answers each worker about its own notices only.

A worker takes back its own notice by its delivery ID once what it was about is over. iii stops showing it at once. The device is asked once a minute for an hour, also when the notice was on its way just then. The publisher receives `{"withdraw":"<receipt>"}` and sends a native ntfy delete event for that sequence. The original remains in the cache until it expires. A device may still sound before it receives the deletion. Opening a decision link must never decide anything.

## Chats

`notify::chat-notice` is a phone function for iii's harness: name it there as `notices.phone_function`. The harness says that a chat needs the person, is done, failed or stopped at a limit, and later that this is over. It decides whether and when, and tries again. notify puts it in fixed words, with nothing of the chat in them, since a locked screen shows them.

| Setting | Default |  |
| --- | --- | --- |
| `NOTIFY_CONSOLE_URL` | none | The console's HTTPS origin, which a tap opens. Inbox's messages about what waits in a chat may open it too. Without it, or with anything else in it, the notice opens nothing. |
| `NOTIFY_CHAT_LINKS` | `false` | `true`: a tap opens the chat itself, at `/#/chat/<session id>`. Only for a console that knows this address. A notice about several chats opens the console. |
| `INBOX_CHAT_NOTICE` | `false` | The same value as Inbox has. `true`: Inbox leaves to this whatever a chat waits for besides a held call. |

The publisher must accept a `click` at that origin.

It answers `sent`, `refused` (surely not sent, so the harness asks again) or `unknown` (it may have rung, so nobody asks again). Under one `id` a higher `revision` replaces the older notice on the device, and an older one that comes late does not ring.

So that the device does not ring twice for one thing, it looks for Inbox's receipts of what the chat waits for:

- **A held call:** any receipt means Inbox sees to it, also after a refusal or a lost answer. With none it answers `refused` until the call is a minute old, because Inbox may be about to tell, and then rings.
- **Anything else,** while `INBOX_CHAT_NOTICE` is off: the same, but only a notice the service took counts. With it on, it rings at once.
- **What only the person can do** (`action`), while `INBOX_CHAT_NOTICE` is off: it calls for no ring, because Inbox tells of that itself, once an hour at most about a chat. An installation without Inbox needs the variable on, or nobody tells of it.
- **Several things:** it rings if one of them calls for it.

An agent's call comes from the harness as well, so deny `notify::chat-notice` to agents, as `iii-permissions.yaml` does. `notify::status` leaves out a chat's notice that was refused, which the harness shows in the console meanwhile.

Receipts of chats go once they are two days old if their notice is off the device or never reached it, and after two weeks in any case. A notice older than that stays on the device until the person removes it. This needs the `state` worker 0.24.0 or later: an older one keeps an empty entry for each, which a notify from before this function cannot read.

## Notifications

Choose **Phone** (`notify::tell-way`) in iii’s `notifications` worker to get notices away from the console. Only that worker can send or take them back. The publisher must accept exactly these combinations for this way, with an optional link to the start page at `NOTIFY_CONSOLE_URL`.

| Title | Message | Priority |
| --- | --- | --- |
| This device now gets notices from iii | It was switched on in iii's settings. | 3 |
| A test from iii | It works. There is nothing to do. | 3 |
| A chat has something for you | Open iii to see it. | 3, or 4 if urgent |
| iii has something for you | Open iii to see it. | 3, or 4 if urgent |
| A chat needs you | Open iii to see it. | 3, or 4 if urgent |
| A chat failed | Open iii to see it. | 3, or 4 if urgent |
| A chat stands at a usage limit | Open iii to see it. | 3, or 4 if urgent |
| A chat is finished | Open iii to see it. | 3, or 4 if urgent |

Every other title becomes “A chat has something for you”, even when you let `notifications` send custom titles. Without the ntfy backend, notify answers `refused`. Receipts follow the [chat rules](#chats) and are kept separate.

## How it stays the person's

`notify::send` is marked `sends_to_person` (`person-approval`): it reaches nobody but the person, so it asks nobody first. It takes no chat and no recipient; its handler calls `messages::notes::send`, itself `sends_to_person`, through that function's contract, and `messages` picks the chat: the first named in `MESSAGES_OWN_CHATS` that holds nobody but the account, checked alone at the moment it sends. With no such chat the send is refused (`NowhereToTell`), and nothing is sent. The personal chat gets the `details`, the link and the actions as well. A chat that gained a member is never one it sends to, whoever calls.

## Functions

| Function | For |
| --- | --- |
| `notify::send` | Tell the person something |
| `notify::status` | Read aggregate delivery trouble without revealing notices |
| `notify::on-status-change` | Observe private changes to aggregate counts |
| `notify::delivery` | Check the calling worker’s own receipt after a relay restart |
| `notify::withdraw` | Take back one of the calling worker’s own notices once it is over |
| `notify::chat-notice` | Tell of a chat on the device, or take that back, for iii's harness alone |
| `notify::tell-way` | Send or take back a phone notice for iii’s `notifications` worker alone |
| `notify::notices` | The notices that still stand, whole, for the `inbox` worker alone |

## Permissions

In chat mode agents can call `notify::send` to tell the person something in their own chat. The messages worker checks the recipients at send time. Device mode restricts sending to the workers named above. No caller can choose the topic or send to another person.
