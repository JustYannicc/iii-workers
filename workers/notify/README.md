# notify

One way to tell the person something, whatever calls it: an approval waiting, an alert, an enrolment that opened. `notify::send` takes a title, a body, how urgent it is, a link that opens the thing and choices, and delivers it as a message in a chat named as the person's own that they already read (Message yourself on WhatsApp, Note to Self on Signal, Saved Messages on Telegram), through `messages::notes::send` of [`messages`](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages). It asks the person for exactly that call first, as `messages::notes::send` does.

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

No settings of its own. `messages::notes::send` delivers to the first chat named in `MESSAGES_OWN_CHATS` of the [`messages` hub](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages#configuration) that holds only the person when it is sent: one place, set by whoever runs the engine, never by a setting any caller could change.

## How it stays the person's

`notify::send` is marked `sends` (`person-approval`): its handler asks the person for exactly that call before it calls `messages`, with a describe line saying how urgent it is, its title and its body. `messages::notes::send` picks the chat, takes no chat argument, and checks at the moment it sends that the chat holds nobody but the account; with no such chat it is refused (`NowhereToTell`), and nothing is sent. Because both ask the person first, a worker, a schedule or an alert cannot tell the person through it unattended; it becomes `sends_to_person`, with no approval, when the check takes `messages`' own chat as the person themselves.

## Functions

| Function       | For                       |
| -------------- | ------------------------- |
| `notify::send` | Tell the person something |

## Permissions

`notify::send` is not offered to agents in `iii-permissions.yaml`: it asks the person first, so an agent's call waits for them in approval-gate. Its describe function is offered; it changes nothing.
