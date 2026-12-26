---
name: outgoing
description: >-
  Hands a file of this chat to a function that sends files, without putting its content into the call. Use it before sending an attachment to someone, when the sending function takes a key, a SHA-256 and a size.
---

# outgoing

Puts a copy of an attachment of this chat into the bucket for outgoing files and answers what a sending function needs to find it: `key`, `sha256`, `size` and `filename`. The bytes never pass through the conversation.

## When to Use

- The person asks to send a file they attached in this chat, and the sending function takes a file by key and SHA-256.
- The file is too large to put into a call as text or base64.

## Boundaries

- It works in iii's own chats. In a chat that another harness runs it answers `no_chat`: do not try again, say so to the person.
- Only attachments of this very chat, by their id (`a_…`). No path, address, or content, and no file of another chat or of a parent agent. For those, ask the person to attach the file here.
- It sends nothing. Pass all four of its answers unchanged to the sending function, which asks the person.
- The copy is deleted after it was sent, or after about a day. If the sending function no longer finds it, call `outgoing::put` again.
- On `chat_full` or `bucket_full`, do not try again: space comes back only as files are sent or expire. Tell the person.
- Limits are settings a person changes in iii (entry `outgoing`).

## Functions

- `outgoing::put` — copy an attachment of this chat for sending: `{ "from": { "attachment": "a_…" } }`. Fails with `NotPut`, whose `reason` is `no_chat`, `not_found`, `too_large`, `chat_full`, `bucket_full`, `changed` or `unavailable`.
