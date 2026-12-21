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

No settings of its own. `messages::notes::send` delivers to the first chat named in `MESSAGES_OWN_CHATS` of the [`messages` hub](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages#configuration) that holds only the person when it is sent: one place, set by whoever runs the engine, never by a setting any caller could change.

## How it stays the person's

`notify::send` is marked `sends_to_person` (`person-approval`): it reaches nobody but the person, so it asks nobody first. It takes no chat and no recipient; its handler calls `messages::notes::send`, itself `sends_to_person`, through that function's contract, and `messages` picks the chat: the first named in `MESSAGES_OWN_CHATS` that holds nobody but the account, checked alone at the moment it sends. With no such chat the send is refused (`NowhereToTell`), and nothing is sent. A chat that gained a member is never one it sends to, whoever calls.

## Functions

| Function       | For                       |
| -------------- | ------------------------- |
| `notify::send` | Tell the person something |

## Permissions

`notify::send` is offered to agents in `iii-permissions.yaml`: it reaches only the person, in their own chat checked at the send, and keeps the pace of `messages`' other sends, so an agent may tell the person something without asking.
