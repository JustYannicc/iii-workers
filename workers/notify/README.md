# notify

One way to tell the person something, whatever calls it: an approval waiting, an alert, an enrolment that opened. `notify::send` takes a title, a body, how urgent it is, a link that opens the thing and choices, and today delivers it as a message in a chat of the person's own that they already read (Message yourself on WhatsApp, Note to Self on Signal, Saved Messages on Telegram), through [`messages`](https://github.com/JustYannicc/iii-workers/tree/main/workers/messages). When a device can show notifications more directly, it takes that place behind the same function, and no caller changes.

## Install

```sh
iii call compose::add worker=notify worker=messages worker=messages-beeper
```

## Quickstart

Find the person's own chat with `messages::chats::list` and set it once:

```sh
iii call configuration::set '{"id":"notify","value":{"chat":"beeper:!abc:beeper.com"}}'

iii call notify::send title='Approval waiting' body='A payment of 20 francs waits for you.' urgency=urgent
# { "chat": "beeper:!abc:beeper.com", "message": "pending-1" }
```

## Configuration

Entry `notify` in iii's configuration worker. Change it with `configuration::set`; the next call uses the new value.

| Setting | Default | What it does |
| --- | --- | --- |
| `chat` | empty | The person's own chat, as `messages::chats::list` gives its id. `notify::send` refuses until it is set |

## How it stays the person's

Before each delivery the chat is checked to be the person's own: every participant is the account itself. A setting that points at a chat with anyone else in it delivers nothing and says so. That is why a notification needs no person's allow, unlike a message to someone else in `messages`, and why agents may send one without asking. It keeps the pace `messages` keeps on that network.

## Functions

| Function       | For                       |
| -------------- | ------------------------- |
| `notify::send` | Tell the person something |

## Permissions

`notify::send` is allowed to agents: it reaches only the person.
