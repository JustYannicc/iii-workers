---
name: messages-bridges
description: >-
  The bridges backend of messages: a person's own WhatsApp chats (and other networks as their bridges are added) through bridges running on this machine. Use messages::* for chats and messages; nothing of this worker is for an agent to call.
---

# messages-bridges

This worker sits behind `messages`: it answers `messages::*` calls for the networks whose bridge runs on the same machine, WhatsApp first. Its own `messages-bridges::…` functions are internal: the hub calls the backend functions, connect calls the sign-in steps, and the worker's own timer calls the look.

## When to Use

- Reading, searching and writing a person's WhatsApp chats: call `messages::*`, which reaches this worker for accounts named `bridges:whatsapp:…`.
- Never call `messages-bridges::…` directly: every one refuses any caller but the hub or connect.

## Boundaries

- Each account is signed in on connect's page by the person (a QR code or a pairing code); an agent cannot sign one in or out.
- A `BackendUnavailable` failure means a bridge or the server behind it is not answering on this machine; tell the person.
- A `NotSupported` failure names the route: most things beyond sending, replying, editing, unsending, reacting and marking read are done in the network's own app.

## Functions

None for agents: every function of this worker is internal. Use `messages::*`.
