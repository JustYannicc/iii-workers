---
name: chat-history-chatgpt
description: >-
  ChatGPT as a source of chat-history: it reads the data export a person asks ChatGPT for and hands the conversations to chat-history's index. Reach for chat-history's functions to search or read them; this worker is how they get there.
---

# chat-history-chatgpt

ChatGPT offers no way for another program to reach a person's chats: no API, connector or MCP server, and its terms of use forbid extracting them programmatically. What it does offer is the data export (Settings → Data controls → Export data), a zip of every conversation. This worker reads that export from a bucket of iii's storage worker and hands the conversations to [`chat-history`](https://github.com/JustYannicc/iii-workers/tree/main/workers/chat-history), which searches them.

It keeps the branch of each conversation the person last saw, and only what they and ChatGPT wrote, a canvas document written whole included: no system or tool messages, no code ChatGPT ran or searches it made, no hidden custom instructions or memory, no reasoning. An image is `[image]`, a voice message its transcript.

## When to Use

- Never directly: search, read and list ChatGPT conversations with `chat-history::search`, `chat-history::read` and `chat-history::list`, and import with `chat-history::import`.
- To see whether an export waits to be imported: `chat-history::status`, which asks this worker.

## Boundaries

- As fresh as the last export: a conversation newer than it is not there until the person exports again.
- It cannot rename, archive, delete or share in ChatGPT: chat-history's functions for those fail with `NeedsAnotherRoute`: a live source in the person's signed-in session, which OpenAI's terms forbid and is the account holder's choice.
- An export upload under the bucket's prefix is imported on its own (setting `importOnUpload`), and it stays in the bucket until a newer whole one was imported (setting `deleteAfterImport`): the newest export always stays. `chat-history::import` and `chat-history::status` say how much of it the index does not keep (`notKept`): pictures and files, other versions of edited questions and answers, and what ChatGPT sent to tools.
- A whole export removes from the index what ChatGPT no longer has; a file taken out of the zip, or an export of which it cannot read everything, removes nothing, and no older export is deleted for it.

## Functions

- `chat-history-chatgpt::describe` — what chat-history's status shows for ChatGPT: that it reads an export, and the exports it holds. chat-history calls it.
- `chat-history-chatgpt::import` — reads the newest export (or the one named) and hands it to chat-history's index; fails with `ImportFailed` and the reason, or `OlderExport` for one uploaded before the one last imported or being imported. chat-history::import calls it.
- `chat-history-chatgpt::forget-exports` — deletes every export the bucket holds under the prefix, the newest too. chat-history::forget-all calls it; a person calls it after chat-history::forget, since the exports still hold what was forgotten.
- `chat-history-chatgpt::on-export-uploaded` — the storage worker's upload event, imported when it is an export under the prefix.
