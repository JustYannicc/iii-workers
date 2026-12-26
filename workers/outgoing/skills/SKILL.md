---
name: outgoing
description: >-
  Hands a file of this chat to a function that sends files, without putting its content into the call. Use it before sending an attachment, a screenshot of a browser tab you opened, or a file you downloaded in one to someone, when the sending function takes a key, a SHA-256 and a size.
---

# outgoing

Puts a copy of an attachment, a new screenshot or a browser download into the bucket for outgoing files and answers what a sending function needs to find it: `key`, `sha256`, `size` and `filename`. The bytes never pass through the conversation.

## When to Use

- The person asks to send a file they attached in this chat, and the sending function takes a file by key and SHA-256.
- They ask to send a picture of a page you have open, or a file you downloaded in the browser.
- The file is too large to put into a call as text or base64.

## Boundaries

- It works in iii's own chats. In a chat that another harness runs it answers `no_chat`: do not try again, say so to the person.
- Attachments only of this very chat, by their id (`a_…`). No path, address, or content, and no file of another chat or of a parent agent. For those, ask the person to attach the file here.
- Tabs only when you opened them in this chat with `browser::sessions::start`, and only until a person takes one back or hands one over. On `not_its_tab`, open the page in a tab of your own. While a tab waits for the person, such as to sign in, it is refused too: call again once they are done.
- A screenshot is taken anew, of the visible part of the page. Scroll there and wait until the page stays before you call. On `changed`, wait and call again.
- It sends nothing. Pass all four of its answers unchanged to the sending function, which asks the person.
- Call `outgoing::put` once for each send, also for the same file to two places: the copy is deleted once it was sent, or after about a day. If the sending function no longer finds it, call `outgoing::put` again.
- On `chat_full` or `bucket_full`, do not try again: space comes back only as files are sent or expire. Tell the person.
- Limits are settings a person changes in iii (entry `outgoing`).

## Functions

- `outgoing::put` — copy a file for sending: `{ "from": { "attachment": "a_…" } }`, `{ "from": { "screenshot": { "tab": "b7" } } }` or `{ "from": { "download": { "tab": "b7", "guid": "…" } } }`, the `guid` from `browser::downloads::list`. Fails with `NotPut`, whose `reason` is `no_chat`, `not_found`, `not_its_tab`, `no_page`, `too_large`, `chat_full`, `bucket_full`, `changed` or `unavailable`.
