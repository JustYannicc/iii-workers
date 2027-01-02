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

Each new export replaces what changed, adds what is new, and removes what you deleted in ChatGPT, up to a tenth of the index at once (`removeAtMostPercent`), and only when the index holds nothing newer than the export. An export uploaded before the one last imported, or before one being imported, is refused with `OlderExport`: it could bring back conversations you deleted since. To bring it in anyway, upload it again: it adds what the index lacks, and replaces no newer copy. Where the index does not know when the last export was uploaded, since it was imported before the index kept that, the time of that import counts: an export uploaded before it has to be uploaded again too.

## Configuration

Entry `default-chat-history` in the default Compose namespace (`chat-history` when started directly); changes apply on the next call, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `meaning` | `false` | Search by meaning: embed every conversation through `router::embed`. Off by default, see [Privacy](#privacy). |
| `embeddingProvider` | empty | The `llm-router` provider that embeds; empty lets the router pick. Your conversations go to it. |
| `embeddingModel` | empty | The embedding model; empty for the provider's default. Changing it, or the provider, re-embeds everything. |
| `embedBatch` | `32` | Passages per `router::embed` call. |
| `passageCharacters` | `1500` | Length of an embedded passage. Applies to conversations that are new or changed when next imported; an unchanged one keeps its passages. |
| `removeAtMostPercent` | `10` | How much of what the index holds of a source one import may remove, in percent; one conversation always may go, unless this is 0. When it would be more, none goes. `notRemoved`, in the import's answer and in `chat-history::status`, says how many the export lacks that stayed. To let them go, raise it and import the export again. |
| `searchLimit` | `10` | Conversations a search returns unless asked. |
| `readLimit` | `40` | Messages a read returns unless asked. |
| `snippetWords` | `24` | Words in a search snippet. A hit found only by meaning shows the first 300 characters of its passage instead. |

Where the index lives is the host's business, read once at start: `CHAT_HISTORY_DATA_DIR` (default `data/chat-history`) holds `index.sqlite`.

## Functions

| Function | Does | Fails with |
| --- | --- | --- |
| `chat-history::search` | Conversations by words in titles and messages, and by meaning when on; source and dates narrow it | `InvalidDate`, `NoWords`, `MeaningUnavailable` |
| `chat-history::read` | One conversation's messages, a page at a time, or from a hit's message | `NotFound`, `PageTooLarge` |
| `chat-history::list` | Conversations, most recently active first | `InvalidDate` |
| `chat-history::status` | Per source: running or not, how it is connected, the exports it holds; what the index holds and how fresh, and what the last import left out and left standing |  |
| `chat-history::import` | Has a source bring in its conversations, from an export uploaded no earlier than the one last imported | `NoSource`, `ImportFailed`, `OlderExport` |
| `chat-history::forget` | Removes one conversation from this index, off the disk; the assistant and the stored exports keep it | `NotFound` |
| `chat-history::forget-all` | Empties this index of a source (or every source), has the sources delete their stored exports, and stops imports that started before; names any source that did not delete them all |  |
| `chat-history::continue` | Sends the person's next message in a conversation, in the assistant | `NeedsAnotherRoute` |
| `chat-history::rename` | Renames a conversation, in the assistant | `NeedsAnotherRoute` |
| `chat-history::move` | Moves a conversation into a project, in the assistant | `NeedsAnotherRoute` |
| `chat-history::archive` | Archives a conversation in the assistant | `NeedsAnotherRoute` |
| `chat-history::unarchive` | Takes a conversation out of the archive, in the assistant | `NeedsAnotherRoute` |
| `chat-history::delete` | Deletes a conversation, in the assistant | `NeedsAnotherRoute` |
| `chat-history::share` | A share link anyone holding it can open, made in the assistant | `NeedsAnotherRoute` |
| `chat-history::unshare` | Removes a conversation's share link, in the assistant | `NeedsAnotherRoute` |
| `chat-history::shared-links` | Every shared link of the account, in the assistant | `NeedsAnotherRoute` |
| `chat-history::archive-all` | Archives every conversation of the account, in the assistant | `NeedsAnotherRoute` |
| `chat-history::delete-all` | Deletes every conversation of the account, in the assistant | `NeedsAnotherRoute` |
| `chat-history::on-conversations-changed` | Raised when an import adds, changes or removes conversations: the source, counts and ids |  |

A read fits in 80,000 bytes of JSON. If `nextTextOffset` is present, pass it as `textOffset` with the returned `offset` and omit `fromMessage` to continue the same message. Once complete, pass `nextOffset` as `offset` for the following messages. `PageTooLarge` means the conversation details or a message id alone leave too little room.

When search by meaning skips passages still being prepared, `unpreparedPassages` counts them within the requested source and dates.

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
| Share a link | `chat-history::share` |  | the same live source |  |
| Remove a shared link | `chat-history::unshare` |  | the same live source |  |
| See shared links | `chat-history::shared-links` |  | the same live source |  |
| Archive all | `chat-history::archive-all` |  | the same live source |  |
| Delete all | `chat-history::delete-all` |  | the same live source |  |

A function in the middle column fails with `NeedsAnotherRoute`, naming that route, whatever the source: every source reads an export, so none is asked. The live route acts in the person's own session on chatgpt.com, which OpenAI's terms of use forbid doing programmatically: building it is the account holder's choice. Once it is built, `continue`, `move`, `delete`, `delete-all`, `share` and `unshare` ask the person first, each time, since others can be reached or lose something: their inputs already take the conversation's `title`, so the person reads which one it is.

## Forgetting

Removing a conversation from this index and deleting it in the assistant are two different things, and never mixed:

- `chat-history::forget` removes one conversation from this index: its messages, its words in the full-text index and its passages for search by meaning. The assistant keeps it, and so do the exports the source stores: the answer says how many there are (`exports`, null when the source could not list them), and importing one that holds it brings it back. To be rid of those too, call `chat-history-<source>::forget-exports`, which deletes them all, the newest included.
- `chat-history::forget-all` empties the index of one source or of all of them, with their import records, and has each source delete the exports it holds (ChatGPT's source: every export under its prefix in the storage bucket). A source that is not running, or fails on the way, is named in `notReached`: some or all of its exports are still there, and `exports` does not count those it had deleted. No import that started before fills the index again, whether or not the exports could be deleted.
- Deleting in the assistant would be `chat-history::delete` and `delete-all`, which refuse for now.

What is forgotten is gone from the index's files on disk, not only from its tables: SQLite's `secure_delete` overwrites freed pages, the full-text indexes use FTS5's `secure-delete` so a deleted row's words leave the index at once, and the write-ahead log is checkpointed and truncated after every forget. A test reads every table and the raw files after a forget and finds none of the conversation's words. An import deletes no export: ChatGPT's source stores each upload until the person deletes it, and `chat-history::status` lists them. What the index does not keep is in the exports only: pictures and files, other versions of edited questions and answers, reasoning, and what went to and from tools. `chat-history::import` answers how much of it there was (`notKept`), and `chat-history::status` keeps that for the last import, an upload's too.

## Sources

A source is a worker named `chat-history-<source>` that serves the contracts `sourceContracts("<source>")` from `chat-history/contracts` gives it:

- `chat-history-<source>::describe`: how it reaches the assistant (`export` or `live`), and the exports it stores with name, size and upload time, null when it could not list them. The layer finds sources by this id in the engine's function list, as `judge` finds its providers.
- `chat-history-<source>::import`: reads the assistant's conversations and hands them to the index through `chat-history::ingest::begin`, `ingest::add` in batches, and `ingest::finish`. It tells `ingest::begin` when it started itself (`startedAt`, taken before it looks for an export; `ImportGone` when `forget-all` emptied the source since) and when the export was uploaded (`uploadedAt`), and fails with `OlderExport`, before reading anything, when that is before the `notBefore` it was given, or when `ingest::begin` says so. A conversation of which it could not read a part it hands over as `incomplete` and counts in `skipped`. It says how many messages of other versions a conversation has (`otherVersions`), so that a copy that got shorter can be told from one that was read badly. It deletes no export for having read it. Right before `ingest::begin` it looks whether the export is still there, and opens nothing when it is not.
- `chat-history-<source>::forget-exports`: deletes the exports it holds.

The index replaces a changed conversation whole, keeps an unchanged one, and on `finish` removes those a whole import no longer has (the source says when it is not whole). A worse copy never replaces the stored one (`kept`): one that is older or `incomplete`, or that has fewer messages than its `otherVersions` account for. An import with anything `skipped` removes nothing, nor does one of an export whose newest conversation is older than the index's, and none removes more than `removeAtMostPercent` allows; `notRemoved` counts what stayed. An upload time still to come is a wrong clock: it never keeps a later export out. One import per source is open at a time: a new one replaces one still open, whose next call answers `ImportGone`. `ingest::begin` refuses an export uploaded before the one last imported or before the one still open (`OlderExport`), so an older export never undoes a newer one, whichever is read first. A source that reads the assistant itself gives the time it began to read. `chat-history::import` waits up to 30 minutes for the source.

## Why its own SQLite file

The index is a SQLite file of the worker's own (`node:sqlite`, with SQLite's full-text search), as the `events` worker keeps its own, not a table of iii's `database` worker. `database::query` and `database::execute` record their input and output in the engine's traces, so every imported message and every row a search returns would be there. The one way to use `database` without that is to turn trace payloads off for the whole `database` worker (`III_DISABLE_TRACE_PAYLOADS` on its process): that hides every other caller's queries from the traces too, on every database it serves, which is a choice for whoever runs the engine, not for this worker. A change to `database` that keeps one connection's rows out of traces is in [docs/upstream.md](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md) ("Keep a database's rows out of traces"). The exports live in iii's `storage`.

## Privacy

Your conversations are as private as anything you have.

- The worker turns trace payloads off (`III_DISABLE_TRACE_PAYLOADS=1`), so no input or output of its functions reaches the engine's traces; so does ChatGPT's source. Both set it whatever their environment says: a host that sets it to `0` does not turn capture back on. Checked on an iii 0.27.1 engine: a conversation pushed through `chat-history::ingest::begin`, `add` and `finish` by a caller with payloads off, then read back, left none of its words in any trace or log the engine kept. The engine's own span for each call, and the worker's `execute` span, carry no payload.
- Its wide events carry ids, counts, modes and file names: never a title, a message or a query. So does the event it raises.
- Failures say what went wrong without quoting an export.
- Forgetting removes a conversation from the index's files, not only from its tables; the stored exports keep it until they are deleted (see [Forgetting](#forgetting)).
- With `meaning` on, the passages go to `router::embed`, and so does every query searched by meaning (the default mode, `both`, is one). `llm-router` records the input of its calls in the engine's traces, so your conversations would be in them. That is why it is off by default. Turn it on with a provider you trust, and on an engine whose traces you keep to yourself.

## Permissions

Search, read, list and status only read the index, so agents may call them without approval. They may import too: it does what an upload does by itself, and never takes an older export. Forget and forget-all delete from the index for good (and forget-all the stored exports), so they need approval. The actions in the assistant refuse every call for now. The ingest functions are for sources, `chat-history::embed` is the worker's own background embedder, `chat-history::on-conversations-changed` is an event and `chat-history::on-config-change` re-reads the settings; agents may call none of them.

## Observability

Each invocation is one wide event in the engine's logs (`engine::logs::list` with the call's trace id): for a search its mode, limit, how it was searched and how many hits; for an import the file and the counts. Embedding after an import runs a batch per `chat-history::embed` call, one wide event each, with how many are left.
