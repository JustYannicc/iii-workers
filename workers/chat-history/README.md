# chat-history

Search and read your past conversations with AI assistants from any agent on iii, the way the ChatGPT desktop app searches your web chats. It is a layer: one index, searched by words and (when you turn it on) by meaning, with each assistant a source worker behind it. ChatGPT's source is [`chat-history-chatgpt`](https://github.com/JustYannicc/iii-workers/tree/main/workers/chat-history-chatgpt), which reads ChatGPT's data export; the next assistant is one more source, with no change here.

## Install

```sh
iii call compose::add worker=chat-history
iii call compose::add worker=chat-history-chatgpt
```

ChatGPT's source reads exports from a bucket of iii's [`storage`](https://github.com/iii-hq/workers/tree/main/storage) worker, `chat-history` unless its settings say otherwise: add that bucket to `storage`'s configuration first. Search by meaning also needs [`llm-router`](https://github.com/iii-hq/workers/tree/main/llm-router) with a provider that embeds; without it, search by words works alone.

## Quickstart

In ChatGPT, open Settings → Data controls → Export data. The export arrives by email as a zip (it can take a while, and the link expires after 24 hours). Upload it to the bucket under `chatgpt/`: ChatGPT's source sees the upload and imports it. To import by hand, or again:

```sh
iii call chat-history::import
# { "source": "chatgpt", "file": "….zip", "conversations": { "added": 812, "changed": 0, "unchanged": 0, "removed": 0 }, "messages": 9644, … }

iii call chat-history::search query="sourdough starter smells like acetone"
# { "hits": [ { "source": "chatgpt", "title": "Sourdough starter rescue", "conversationId": "…", "messageId": "…", "snippet": "…the **acetone** smell means it is hungry…", "url": "https://chatgpt.com/c/…" } ], "asOf": "…", "retrieval": "words", … }

iii call chat-history::read conversationId=… fromMessage=…
```

Each new export replaces what changed, adds what is new, and removes what you deleted in ChatGPT.

## Configuration

Entry `default-chat-history` in the default Compose namespace (`chat-history` when started directly); changes apply on the next call, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `meaning` | `false` | Search by meaning: embed every conversation through `router::embed`. Off by default, see [Privacy](#privacy). |
| `embeddingProvider` | empty | The `llm-router` provider that embeds; empty lets the router pick. Your conversations go to it. |
| `embeddingModel` | empty | The embedding model; empty for the provider's default. Changing it, or the provider, re-embeds everything. |
| `embedBatch` | `32` | Passages per `router::embed` call. |
| `passageCharacters` | `1500` | Length of an embedded passage. Applies to conversations that are new or changed when next imported; an unchanged one keeps its passages. |
| `searchLimit` | `10` | Conversations a search returns unless asked. |
| `readLimit` | `40` | Messages a read returns unless asked. |
| `snippetWords` | `24` | Words in a search snippet. A hit found only by meaning shows the first 300 characters of its passage instead. |

Where the index lives is the host's business, read once at start: `CHAT_HISTORY_DATA_DIR` (default `data/chat-history`) holds `index.sqlite`.

## Functions

| Function | Does | Fails with |
| --- | --- | --- |
| `chat-history::search` | Conversations by words in titles and messages, and by meaning when on; source and dates narrow it | `InvalidDate`, `NoWords`, `MeaningUnavailable` |
| `chat-history::read` | One conversation's messages, a page at a time, or from a hit's message | `NotFound` |
| `chat-history::list` | Conversations, most recently active first | `InvalidDate` |
| `chat-history::status` | Per source: running or not, how it is connected, what it can do, the exports it holds; what the index holds and how fresh |  |
| `chat-history::import` | Has a source bring in its conversations | `NoSource`, `ImportFailed` |
| `chat-history::forget` | Removes one conversation from this index, off the disk; the assistant keeps it | `NotFound` |
| `chat-history::forget-all` | Empties this index of a source (or every source), stops imports of it still running, and has the sources delete their stored exports; names any it could not reach |  |
| `chat-history::continue` | Sends the person's next message in a conversation, in the assistant | `NotFound`, `NoSource`, `NeedsAnotherRoute`, `NotPossible`, `ActionFailed` |
| `chat-history::rename` | Renames a conversation in the assistant, and in the index when it does | `NotFound`, `NoSource`, `NeedsAnotherRoute`, `NotPossible`, `ActionFailed` |
| `chat-history::move` | Moves a conversation into a project, in the assistant | `NotFound`, `NoSource`, `NeedsAnotherRoute`, `NotPossible`, `ActionFailed` |
| `chat-history::archive` | Archives a conversation in the assistant | `NotFound`, `NoSource`, `NeedsAnotherRoute`, `NotPossible`, `ActionFailed` |
| `chat-history::unarchive` | Takes a conversation out of the archive, in the assistant | `NotFound`, `NoSource`, `NeedsAnotherRoute`, `NotPossible`, `ActionFailed` |
| `chat-history::delete` | Deletes a conversation in the assistant, and from the index when it does | `NotFound`, `NoSource`, `NeedsAnotherRoute`, `NotPossible`, `ActionFailed` |
| `chat-history::share` | A share link anyone holding it can open, made in the assistant, only on the person's allow | `NotFound`, `NoSource`, `NeedsAnotherRoute`, `NotPossible`, `ActionFailed`, `NeedsPersonApproval` |
| `chat-history::unshare` | Removes a conversation's share link, in the assistant | `NotFound`, `NoSource`, `NeedsAnotherRoute`, `NotPossible`, `ActionFailed` |
| `chat-history::shared-links` | Every shared link of the account, in the assistant | `NotFound`, `NoSource`, `NeedsAnotherRoute`, `NotPossible`, `ActionFailed` |
| `chat-history::archive-all` | Archives every conversation of the account, in the assistant | `NotFound`, `NoSource`, `NeedsAnotherRoute`, `NotPossible`, `ActionFailed` |
| `chat-history::delete-all` | Deletes every conversation of the account, in the assistant | `NotFound`, `NoSource`, `NeedsAnotherRoute`, `NotPossible`, `ActionFailed` |
| `chat-history::on-conversations-changed` | Raised when an import adds, changes or removes conversations: the source, counts and ids |  |

Search ranks titles and messages that hold every word (titles first); when no single title or message holds them all, it returns those holding some, saying so in `note`. With meaning on, the words and the meaning are ranked together by reciprocal rank fusion. Each answer's `asOf` is when the newest import ran, and `nextOffset` where the next page starts (pass it as `offset`), up to the first 500 hits.

`MeaningUnavailable` includes a finite `category` (`router_failed`, `vector_count_mismatch`, `meaning_off`, `model_missing` or `model_mismatch`) and a `reason` with detail.

## What a person can do with their chats, and here

Everything the ChatGPT app lets a person do with their conversations, each with the function an agent uses for it and how ChatGPT's source does it: through the route ChatGPT offers (its data export: it has no API for a person's chats), only through another route (named), or not at all. 16 in all: 5 through the export, 11 need another route, none is impossible.

| In the ChatGPT app | Function | Through the export (5) | Needs another route (11) | Not possible (0) |
| --- | --- | --- | --- | --- |
| Search chats | `chat-history::search` | yes: by words, and by meaning when turned on |  |  |
| Open and read a chat | `chat-history::read` | yes |  |  |
| See recent chats | `chat-history::list` | yes |  |  |
| New chats show up | `chat-history::on-conversations-changed` | yes, at each import: as fresh as the last export |  |  |
| Export everything | `chat-history::import` | yes, once the person asks ChatGPT for the export |  |  |
| Continue a conversation | `chat-history::continue` |  | a live source in the person's signed-in session, through the signed-in web sessions route |  |
| Rename | `chat-history::rename` |  | the same live source |  |
| Move into a project | `chat-history::move` |  | the same live source |  |
| Archive | `chat-history::archive` |  | the same live source |  |
| Unarchive | `chat-history::unarchive` |  | the same live source |  |
| Delete | `chat-history::delete` |  | the same live source (a conversation deleted in ChatGPT leaves the index at the next import) |  |
| Share a link | `chat-history::share` |  | the same live source, and the person's allow of exactly that call |  |
| Remove a shared link | `chat-history::unshare` |  | the same live source |  |
| See shared links | `chat-history::shared-links` |  | the same live source |  |
| Archive all | `chat-history::archive-all` |  | the same live source |  |
| Delete all | `chat-history::delete-all` |  | the same live source |  |

A function in the middle column fails with `NeedsAnotherRoute`, naming that route; one an assistant does not offer at all fails with `NotPossible` and the reason. The live route acts in the person's own session on chatgpt.com, which OpenAI's terms of use forbid doing programmatically: building it is the account holder's choice. The answers are the source's, not the layer's: a source answers `describe` with each action's state (`done`, `another-route`, `not-possible`), and a source that can do one serves `chat-history-<source>::<action>`, which the same function then calls. `share` publishes a conversation to anyone holding the link, so it also waits for the person to allow exactly that call. It checks in that order: a source that cannot share fails it as any other action does (ChatGPT's with `NeedsAnotherRoute`); one that can share gets `NeedsPersonApproval` until that approval is available on the engine. Either way no source is asked to share.

## Forgetting

Removing a conversation from this index and deleting it in the assistant are two different things, and never mixed:

- `chat-history::forget` removes one conversation from this index: its messages, its words in the full-text index and its passages for search by meaning. The assistant keeps it, and the next import of an export that still holds it brings it back.
- `chat-history::forget-all` empties the index of one source or of all of them, with their import records, stops any import of them still running, and has each source delete the exports it holds (ChatGPT's source: every export under its prefix in the storage bucket). A source it cannot reach is named in `notReached`, its exports still there.
- Deleting in the assistant is `chat-history::delete` and `delete-all`, through the source.

What is forgotten is gone from the disk, not only from the tables: SQLite's `secure_delete` overwrites freed pages, the full-text indexes use FTS5's `secure-delete` so a deleted row's words leave the index at once, and the write-ahead log is checkpointed and truncated after every forget. A test reads every table and the raw files after a forget and finds none of the conversation's words. ChatGPT's source also deletes an export from the bucket once it is imported (its setting `deleteAfterImport`, on by default).

## Sources

A source is a worker named `chat-history-<source>` that serves the contracts `sourceContracts("<source>")` from `chat-history/contracts` gives it:

- `chat-history-<source>::describe`: how it reaches the assistant (`export` or `live`), the exports it holds, and for each action whether it can and why not. The layer finds sources by this id in the engine's function list, as `judge` finds its providers.
- `chat-history-<source>::import`: reads the assistant's conversations and hands them to the index through `chat-history::ingest::begin`, `ingest::add` in batches, and `ingest::finish`.
- `chat-history-<source>::forget-exports`: deletes the exports it holds.
- `chat-history-<source>::<action>` for each action it can do (`continue`, `rename`, `move`, `archive`, `unarchive`, `delete`, `share`, `unshare`, `shared-links`, `archive-all`, `delete-all`), failing with `ActionFailed` and its reason when the assistant refuses.

The index replaces a changed conversation whole, keeps an unchanged one, and on `finish` removes those a whole import no longer has (the source says when it is not whole). One import per source is open at a time: a new one replaces an older one still open, whose next call answers `ImportGone`, so an older import never removes what a newer one brought in. `chat-history::import` waits up to 30 minutes for the source.

## Why its own SQLite file

The index is a SQLite file of the worker's own (`node:sqlite`, with SQLite's full-text search), as the `events` worker keeps its own, not a table of iii's `database` worker. `database::query` and `database::execute` record their input and output in the engine's traces, so every imported message and every row a search returns would be there. The one way to use `database` without that is to turn trace payloads off for the whole `database` worker (`III_DISABLE_TRACE_PAYLOADS` on its process): that hides every other caller's queries from the traces too, on every database it serves, which is a choice for whoever runs the engine, not for this worker. A change to `database` that keeps one connection's rows out of traces is in [docs/upstream.md](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md) ("Keep a database's rows out of traces"). The exports live in iii's `storage`.

## Privacy

Your conversations are as private as anything you have.

- The worker turns trace payloads off (`III_DISABLE_TRACE_PAYLOADS=1`), so no input or output of its functions reaches the engine's traces; so does ChatGPT's source. Both set it whatever their environment says: a host that sets it to `0` does not turn capture back on. Checked on an iii 0.27.1 engine: a conversation pushed through `chat-history::ingest::begin`, `add` and `finish` by a caller with payloads off, then read back, left none of its words in any trace or log the engine kept. The engine's own span for each call, and the worker's `execute` span, carry no payload.
- Its wide events carry ids, counts, modes and file names: never a title, a message or a query. So does the event it raises.
- Failures say what went wrong without quoting an export.
- Forgetting removes a conversation from the disk, not only from the tables (see [Forgetting](#forgetting)).
- With `meaning` on, the passages go to `router::embed`, and so does every query searched by meaning (the default mode, `both`, is one). `llm-router` records the input of its calls in the engine's traces, so your conversations would be in them. That is why it is off by default. Turn it on with a provider you trust, and on an engine whose traces you keep to yourself.

## Permissions

Search, read, list and status only read the index, so agents may call them without approval. Everything else needs approval: import, forget and forget-all change the index (and forget-all deletes the stored exports); the actions in the assistant change the assistant itself, and share also waits for the person to allow exactly that call. They declare themselves writes to the rules. The ingest functions are for sources, `chat-history::embed` is the worker's own background embedder, `chat-history::on-conversations-changed` is an event and `chat-history::on-config-change` re-reads the settings; agents may call none of them.

## Observability

Each invocation is one wide event in the engine's logs (`engine::logs::list` with the call's trace id): for a search its mode, limit, how it was searched and how many hits; for an import the file and the counts. Embedding after an import runs a batch per `chat-history::embed` call, one wide event each, with how many are left.
