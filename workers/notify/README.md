# notify

One way to tell the person something, whatever calls it: an approval waiting, an alert, an enrolment that opened. `notify::send` takes a title, a body, how urgent it is, a link that opens the thing and choices, and today delivers it as a message in a chat named as the person's own that they already read (Message yourself on WhatsApp, Note to Self on Signal, Saved Messages on Telegram), through [`messages`](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages). When a device can show notifications more directly, it takes that place behind the same function, and no caller changes.

## Install

```sh
iii call compose::add worker=notify worker=messages worker=messages-beeper
```

## Quickstart

Whoever runs the engine names the person's own chat once, in the `messages` hub's environment (`messages::chats::own-candidates` proposes some):

```sh
MESSAGES_OWN_CHATS=beeper:!abc:beeper.com
```

Then, with `messages` started with it:

```sh
iii call notify::send title='Approval waiting' body='A payment of 20 francs waits for you.' urgency=urgent
# { "chat": "beeper:!abc:beeper.com", "message": "pending-1" }
```

## Configuration

No settings of its own. It delivers to the first chat named in `MESSAGES_OWN_CHATS` of the [`messages` hub](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages#configuration) that holds only the person now: one place, set by whoever runs the engine, never by a setting any caller could change.

## How it stays the person's

It sends a plain text, only to a chat named as the person's own that holds nobody else, as the backend reports it now; `messages` checks the same again at the moment it sends: a chat that has gained a member needs the person's approval there, so the notification is refused with `NeedsPersonApproval`, and one that cannot be read is refused too. With no such chat, nothing is delivered, and it says so. That is why agents may send a notification without asking; `messages` asks no approval for it. It keeps the pace `messages` keeps on that network.

## Functions

| Function       | For                       |
| -------------- | ------------------------- |
| `notify::send` | Tell the person something |

## Permissions

`notify::send` is allowed to agents: it reaches only the person.
