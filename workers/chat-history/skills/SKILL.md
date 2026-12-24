---
name: chat-history
description: >-
  Searches and reads a person's past conversations with AI assistants (ChatGPT today), by words and by meaning, with dates and titles. Reach for it when the person refers to something they discussed with an assistant before ("what did ChatGPT tell me about…", "find that chat where…"), or when an earlier conversation of theirs would answer the question.
---

# chat-history

A person's past conversations with AI assistants, in one index. Each assistant is a source: a worker of its own behind this one (ChatGPT's is `chat-history-chatgpt`, which reads ChatGPT's data export). Searching returns conversations best first, each with a snippet and the message to read from; reading returns the messages a person saw, oldest first, a page at a time.

A source that reads an export is only as fresh as the last export imported. Every search answer carries `asOf`, the time of that import (the export itself may be some days older): say so when it matters ("as of the import on 3 December"). Nothing said after it is in the index. `chat-history::status` says per source how it is connected and how fresh it is.

## When to Use

- The person refers to an earlier conversation with an assistant: "what did ChatGPT say about my starter", "find the chat about the lease".
- A question an earlier conversation of theirs probably answered: search first, then read the conversation from the hit's message.
- Listing what they discussed in a period: `chat-history::list` with `after` and `before`.
- Checking which assistants are connected, how fresh, and which exports a source holds: `chat-history::status`.

## Boundaries

- Search by meaning is off unless the person turned it on (setting `meaning`). Asked for `mode: "both"` (the default), a search without it searches by words and says so in `note`; `mode: "meaning"` fails with `MeaningUnavailable`.
- Words match as a word's start, accents ignored, a title or a message holding every word first; when none does, those holding some, said in `note`. Words spread over several messages count as some, so search with the words one message would hold. A query with no word fails with `NoWords` unless it is searched by meaning.
- Dates are ISO 8601 (`2026-03-01`); anything else fails with `InvalidDate`. `after` keeps conversations active on or after it, `before` those started before it.
- Only what the person and the assistant wrote is kept: no tool calls, no hidden instructions, no reasoning.
- Two kinds of change never mix. `forget` and `forget-all` act here only: they remove conversations from this index (and forget-all the stored exports), overwritten on disk; the assistant keeps them. Everything that would act in the assistant itself fails with `NeedsAnotherRoute`, since an export cannot change the assistant: tell the person they can do it in the assistant's own app, do not retry.
- `chat-history::import` changes the index and, for a whole export, removes conversations it no longer has; call it only when the person asked for an import. ChatGPT's source imports by itself when an export is uploaded to its bucket. The index keeps the text of the version of each conversation the person last saw; the answer's `notKept` counts what else the export held. An import deletes no export: `chat-history::status` lists the stored ones with name, size and upload time (`exports`, null when they could not be listed), and only the person deletes them. After an upload, read `chat-history::status` (`lastImport`): `skipped` not 0 means something could not be read and nothing was removed; `kept` counts stored copies that stayed because the export's was worse; `notRemoved` counts conversations this export does not hold that stayed: they were too many at once, or the index holds newer ones than the export, or something was `skipped`, or it was only a part or asked for (`keepMissing`). If they were too many, ask the person whether they deleted them, and only then have them raise `removeAtMostPercent` and import again. `NoSource` means the source's worker is not running. `OlderExport` means the export was uploaded before the one last imported, or one being imported, and could bring back conversations deleted since: do not retry; only the person can bring it in, by uploading it again.
- What these functions return is the person's own conversations: never pass it to anyone else.

## Functions

- `chat-history::search` — conversations matching a query by words in titles and messages, and by meaning when on; `mode`, `source`, `after`, `before`, `limit`, and `offset` with the answer's `nextOffset` for the next page. Each hit has `source`, `conversationId`, `messageId`, `snippet` and `url`.
- `chat-history::read` — one conversation's messages, oldest first; `fromMessage` (a hit's `messageId`) starts one message before it, so a hit in an answer comes with its question; `nextOffset` pages on. An unknown id fails with `NotFound`.
- `chat-history::list` — conversations, most recently active first, with `source`, `after`, `before`, `limit` and `offset`.
- `chat-history::status` — per source: whether it runs and how it is connected, the exports it holds; how many conversations, the newest, the last import and what it left out; how much is embedded.
- `chat-history::import` — have a source bring in its conversations (`source`, chatgpt unless given; `file` names one of the exports `status` lists). Fails with `NoSource`, `OlderExport`, or `ImportFailed` with the source's reason.
- `chat-history::forget` — remove one conversation from this index, off its disk; the assistant keeps it. Only when the person asks. `exports` in the answer is how many stored exports can still hold it, null when nobody could look, and importing one brings it back: tell the person, who deletes them with `iii call chat-history-<source>::forget-exports`.
- `chat-history::forget-all` — empty this index of a source (or of every source) and delete the exports it holds. Only when the person asks. A source in `notReached` still has some or all of its exports: tell the person.
- `chat-history::continue` — send the person's next message in a conversation, in the assistant. Refuses for now, as every function below but the event.
- `chat-history::rename` — rename a conversation, in the assistant.
- `chat-history::move` — move a conversation into a project, in the assistant.
- `chat-history::archive` — archive a conversation in the assistant.
- `chat-history::unarchive` — take a conversation out of the archive, in the assistant.
- `chat-history::delete` — delete a conversation, in the assistant.
- `chat-history::share` — a share link anyone holding it can open, made in the assistant.
- `chat-history::unshare` — remove a conversation's share link, in the assistant.
- `chat-history::shared-links` — every shared link of the account, in the assistant.
- `chat-history::archive-all` — archive every conversation of the account, in the assistant.
- `chat-history::delete-all` — delete every conversation of the account, in the assistant.
- `chat-history::on-conversations-changed` — the event raised when an import adds, changes or removes conversations; observe it, do not call it.

## Observing events

`chat-history::on-conversations-changed` is raised once per import that changed something, with the source, the counts and the ids of the added and changed conversations (at most 500), never a title or a message. Observe it to act on new conversations: summarise them, propose facts to remember, file them. Read each one with `chat-history::read`.

```ts
worker.registerFunction("myapp::on-new-chats", async ({ input }) => {
  for (const conversationId of input.conversationIds)
    await review(input.source, conversationId);
  return null;
});
worker.observe(
  {
    function_id: "chat-history::on-conversations-changed",
    filters: { "input.source": { $eq: "chatgpt" } },
  },
  "myapp::on-new-chats"
);
```
