---
name: messages-bridges
description: >-
  The bridges backend of messages: a person's own WhatsApp chats (and other networks as their bridges are added) through bridges running on this machine. Use messages::* for chats and messages; nothing of this worker is for an agent to call.
---

# messages-bridges

This worker sits behind `messages`: it answers `messages::*` calls for the networks whose bridge runs on the same machine, WhatsApp first. Its own `messages-bridges::…` functions are internal: the hub calls the backend functions, connect calls the sign-in steps, the worker's own timer calls the look, and the machine's verify calls the account check.

## When to Use

- Reading, searching and writing a person's WhatsApp chats: call `messages::*`, which reaches this worker for accounts named `bridges:whatsapp:…`.
- Never call `messages-bridges::…` directly: every one refuses any caller but the hub or connect.

## Boundaries

- Each account is signed in on connect's page by the person (a QR code or a code, for Telegram also its two-step password; for X, X's own sign-in page in a tab of iii's Browser panel, then their X Chat PIN); an agent cannot sign one in or out. A network may have several accounts (two WhatsApp numbers), each its own `bridges:<network>:<login>` account of `messages::*`, named on connect's page by its number or handle. A second account is refused while some of the network's chats name no account, and such a chat is none of `messages::*`'s while the bridge holds more than one login.
- A login one of this worker's sign-ins started and abandoned is ended by its id in that same flow, or once no other sign-in is at that bridge; any other login at a bridge that no account keeps is reported (`found` on the account check), never ended. One messages-bridges runs per engine.
- Only accounts signed in through connect are offered: a login at a bridge that no account keeps is no account of `messages::*`, and nothing of it can be read or sent through it.
- A `BackendUnavailable` failure means a bridge or the server behind it is not answering on this machine; tell the person. After an `OutcomeUnknown` the message may have gone out: look in the chat before sending again.
- A `NotSupported` failure names the route: most things beyond sending, replying, editing, unsending, reacting and marking read are done in the network's own app.

## Functions

None for agents: every function of this worker is internal. Use `messages::*`.

- `messages-bridges::account::check` — internal, for the machine's verify from the command line alone (any other caller is `Refused`, 403), denied to agents: whether the homeserver still accepts the worker's own token for the account `MESSAGES_BRIDGES_USER` names (`{ user_id, ok }`), and, apart from `ok`, `found`: logins at the bridges no account keeps and no sign-in in the worker's memory holds (`{ count, logins: [{ network, login, identity }], unchecked }`), which the worker reports and never ends, and `waiting_rooms`: how many chats of each network the worker was invited into and has not joined, so they cannot be read although the account is connected; `BackendUnavailable` when the homeserver does not answer or the worker is not set up.
