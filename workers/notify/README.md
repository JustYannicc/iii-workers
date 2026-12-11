# notify

One way to tell the person something, whatever calls it: an approval waiting, an alert, an enrolment that opened. `notify::send` takes a title, a body, how urgent it is, a link that opens the thing and choices, and today delivers it as a message in a chat the person named as their own and already reads (Message yourself on WhatsApp, Note to Self on Signal, Saved Messages on Telegram), through [`messages`](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages). When a device can show notifications more directly, it takes that place behind the same function, and no caller changes.

## Install

```sh
iii call compose::add worker=notify worker=messages worker=messages-beeper
```

## Quickstart

The person names a chat of their own once, in the `messages` settings (`messages::chats::own-candidates` proposes some):

```sh
iii call configuration::set '{"id":"messages","value":{"ownChats":["beeper:!abc:beeper.com"]}}'

iii call notify::send title='Approval waiting' body='A payment of 20 francs waits for you.' urgency=urgent
# { "chat": "beeper:!abc:beeper.com", "message": "pending-1" }
```

## Configuration

No settings of its own. It delivers to the first chat in `ownChats` of the [`messages` settings](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages#configuration), the one place the person names their own chats.

## How it stays the person's

It delivers only to a chat the person named as their own, by its exact id, and `messages` lets a write reach that chat, and no other, without a recorded allow. How a chat looks never decides it. With none named, nothing is delivered, and it says so. That is why agents may send a notification without asking. It keeps the pace `messages` keeps on that network.

## Functions

| Function       | For                       |
| -------------- | ------------------------- |
| `notify::send` | Tell the person something |

## Permissions

`notify::send` is allowed to agents: it reaches only the person.
