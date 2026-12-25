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

Set `NOTIFY_BACKEND=ntfy` only when every device producer supplies a stable `deliveryId` and `INBOX_DECIDE_URL` matches Inbox’s HTTPS origin. The device worker refuses to start without a valid origin. Google Cloud keeps its personal chat route, and so does Connect for a notice without a `deliveryId`. With one, Connect’s notice goes to the device. A device failure never triggers a chat send. Reserve one private topic for the recipient and require authenticated worker registration. Only Inbox, disk-warning, Luma, certificate-renewal, the gateway and Connect may submit device notices. The sender cannot choose a destination. Only Inbox may supply a decision URL from the configured HTTPS origin `INBOX_DECIDE_URL`. Device notices have no actions.

The operator supplies a private local publisher. Set `NOTIFY_NTFY_SOCKET` to its Unix stream socket and `NOTIFY_NTFY_GENERATION_FILE` to a file with 32 lowercase hex characters renewed whenever the relay starts. Both paths may start with `%t/` for the user runtime directory. Restrict access to the trusted service account. The publisher holds the write-only credential and sends only to its fixed topic. The phone has read access only.

Each connection carries one newline-terminated JSON object with `title`, `message`, numeric `priority` and optional `click`. Answer with one JSON line, either `{"kind":"accepted","receipt":"0123456789ab"}` using the relay's message ID or `{"kind":"refused"}` only when nothing was sent. Every other answer or lost response means delivery is unknown.

A durable reservation prevents duplicate dispatch across restarts. Service acceptance does not confirm the phone rang. Only definite refusals are eligible for retry. Cron retries ordinary notices for up to a day. Inbox alone may retry its refused notices after checking they still wait. A crash during dispatch can lose a notice. Unconfirmed attempts are never sent again automatically. `notify::status` counts unknown attempts for two days from the first attempt, expired notices for a day after expiry and Inbox refusals for a day after the last retry time. Disappearing from the display never authorizes a resend. Receipts have no automatic expiry. Monitor state growth and keep the state store private.

`notify::status` says in `device` whether notices go to the device. It is false while they go to personal chat, so a producer that must never use chat reads it before sending. Read `notify::status` on opening and reconnecting. Observe the private `notify::on-status-change` event for a snapshot on the first observed update and then on changes. It carries only `pending`, `retrying`, `unknown`, `expired` and `storageFailure`. Updates can coalesce. Only the `retrying` subset of pending notices is retried automatically by notify. Expired notices went unsent for a day and retries stopped. A storage failure means iii had trouble saving or checking alerts. Counts may be incomplete. Check Inbox. A healthy sweep clears the warning.

`notify/inbox-ids` holds the formula of Inbox's delivery IDs. Inbox sends with it. A function of notify that also tells the person of held calls takes `heldCallDeliveryIds` from there to look up whether Inbox already told of one, in the receipts kept for `inbox`. There are receipts on the device route only, so on the chat route the answer is always no. Another worker cannot ask that: `notify::delivery` answers each worker about its own notices only.

For a settled item Inbox can ask for withdrawal by delivery ID. The publisher receives `{"withdraw":"<receipt>"}` and sends a native ntfy delete event for that sequence. The original remains in the cache until it expires. A device may still sound before it receives the deletion. Opening a decision link must never decide anything.

## How it stays the person's

`notify::send` is marked `sends_to_person` (`person-approval`): it reaches nobody but the person, so it asks nobody first. It takes no chat and no recipient; its handler calls `messages::notes::send`, itself `sends_to_person`, through that function's contract, and `messages` picks the chat: the first named in `MESSAGES_OWN_CHATS` that holds nobody but the account, checked alone at the moment it sends. With no such chat the send is refused (`NowhereToTell`), and nothing is sent. A chat that gained a member is never one it sends to, whoever calls.

## Functions

| Function | For |
| --- | --- |
| `notify::send` | Tell the person something |
| `notify::status` | Read aggregate delivery trouble without revealing notices |
| `notify::on-status-change` | Observe private changes to aggregate counts |
| `notify::delivery` | Check the calling worker’s own receipt after a relay restart |
| `notify::withdraw` | Ask the device to dismiss a settled Inbox notice |

## Permissions

In chat mode agents can call `notify::send` to tell the person something in their own chat. The messages worker checks the recipients at send time. Device mode restricts sending to the workers named above. No caller can choose the topic or send to another person.
