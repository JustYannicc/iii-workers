# chat-history-chatgpt

ChatGPT as a source of [`chat-history`](https://github.com/JustYannicc/iii-workers/tree/main/workers/chat-history): it reads the data export a person asks ChatGPT for, from a bucket of iii's [`storage`](https://github.com/iii-hq/workers/tree/main/storage) worker, and hands the conversations to chat-history's index, which searches them. An export uploaded to the bucket is imported by itself.

## Install

```sh
iii call compose::add worker=chat-history
iii call compose::add worker=chat-history-chatgpt
```

It needs `state`, and `storage` with a bucket for the exports, `chat-history` unless the settings name another: add it to `storage`'s configuration (a `local` bucket keeps the files on the engine's host).

## Quickstart

In ChatGPT, open Settings → Data controls → Export data. The export arrives by email as a zip. Upload it to the bucket under `chatgpt/` (with `storage::presignUrl` and `method: "PUT"`, or anything that writes to the bucket): the upload is imported. Then:

```sh
iii call chat-history::status
# { "sources": [ { "source": "chatgpt", "conversations": 812, "lastImport": { "file": "….zip", … }, "running": { "route": "export", "exports": [ { "name": "….zip", "size": 48210334, "uploadedAt": "…" } ], … } } ], … }

iii call chat-history::search query="sourdough starter"
```

`iii call chat-history::import` imports the newest export by hand, or `file=<name>` one of those it lists under `exports`, unless it was uploaded before the one last imported. The zip holds a split export whole, so upload it as it came. If you put its parts in the bucket one by one, upload each only once the one before it is in: a part uploaded earlier is refused after a later one, and a later one ends the import of an earlier one still running.

## Configuration

Entry `default-chat-history-chatgpt` in the default Compose namespace (`chat-history-chatgpt` when started directly).

| Setting | Default | What it does |
| --- | --- | --- |
| `bucket` | `chat-history` | The storage worker's bucket the exports are uploaded to |
| `prefix` | `chatgpt/` | Where in the bucket ChatGPT's exports go. Keep nothing else there: every `.zip` and `.json` under it counts as an export, and forgetting all chat history deletes them all. Empty means the whole bucket |
| `importOnUpload` | `true` | Import an export as soon as it is uploaded under the prefix; a whole export also removes from the index what ChatGPT no longer has ([The export](#the-export)) |
| `batchSize` | `50` | Conversations per `chat-history::ingest::add` call |

A change of `bucket` or `prefix` leaves the exports where they are: `status`, `forget` and `forget-all` see only those in the new place, so delete the old ones first, or with `storage::deleteObject`.

## Functions

| Function | Does | Fails with |
| --- | --- | --- |
| `chat-history-chatgpt::describe` | How it reaches ChatGPT (an export), and the exports it holds |  |
| `chat-history-chatgpt::import` | Reads an export and hands it to chat-history's index; refuses one uploaded before `notBefore`, or before the one last imported or being imported | `ImportFailed`, `OlderExport` |
| `chat-history-chatgpt::forget-exports` | Deletes every export the bucket holds under the prefix; `chat-history::forget-all` calls it | `ImportFailed` |
| `chat-history-chatgpt::on-export-uploaded` | Imports an export when the storage worker reports its upload |  |

All four are internal: people and agents use chat-history's functions, which call these.

## The export

A zip of `conversations.json`, or in larger exports `conversations-000.json`, `conversations-001.json` and on, and of `group_chats.json`, read one after another; one of these files taken out of the zip is read too, as a part of an export. Each conversation is a tree of messages (an edited message or a regenerated answer starts a branch). A whole export removes from the index what ChatGPT no longer has, within what chat-history's `removeAtMostPercent` allows, and only when the index holds nothing newer; a part of one, or an export with something this worker cannot read, removes nothing.

**What is kept** in the index is the text of the branch last seen: what the person and ChatGPT wrote, an image as `[image]`, a voice message as its transcript, and a canvas document ChatGPT wrote whole, new or rewritten, as `[document: <name>]` and its text. Group chats are conversations of their own; `user` is anybody of the group there.

**What is not kept** in the index is in the export only. Three things are counted, in the import's answer and in `chat-history::status` (`notKept`):

- `files`: pictures and other files.
- `otherVersions`: messages of the other branches, such as a question before it was edited.
- `toolTexts`: what ChatGPT sent to a tool: code it ran, searches it made, changes to a part of a canvas document.

Not counted: system and tool messages, hidden context (custom instructions, memory), reasoning, browsing results, and ChatGPT's other data files, such as `message_feedback.json`.

**What this worker does not know.** OpenAI does not document the export, so there can always be something in one that this worker misses. What it notices makes a conversation incomplete: a content or part of a type it does not know, a message by somebody it does not know, a tree in pieces. It counts in `skipped`, and the incomplete copy goes in only where the index has none. What it does not notice is why an import deletes no export, and why a copy that is older or has fewer messages than the stored one does not replace it unless the export's other versions say why (`kept`). Once this worker reads more of an export, `chat-history::import` reads it again.

### The exports stay

**An import deletes no export.** Each upload stays in the bucket and takes up room there, until the person deletes it. `chat-history::status` lists them with their name, upload time and size (`exports`), or says null when `storage` or `state` did not answer.

- All of them, the newest too: `iii call chat-history-chatgpt::forget-exports`. `chat-history::forget-all` does it as well, and empties the index.
- One of them: `iii call storage::deleteObject bucket=chat-history key=chatgpt/<name>`.

An upload storage dates ahead, since a clock was wrong, counts from when this worker first saw it. It keeps that in iii's `state` (scope `chat-history-chatgpt`), with the export's name, until it next lists the exports and that one is gone; `forget-exports` does so itself.

**Why an export.** ChatGPT's own apps search chats through chatgpt.com's undocumented endpoints, signed in as the person. OpenAI offers no API, connector or MCP server for another program, and its terms of use forbid "automatically or programmatically extracting data". The export is the route OpenAI provides. So this source cannot rename, archive, delete or share a conversation in ChatGPT; a live source acting in the person's own session would be another worker behind the same layer, and a choice about their account.

**Limits.** A conversations file is read whole, so one over about 512 MB fails as too large to read in one piece; a split export's files are read one at a time, and each goes to the index before the next is read. The zip reader trusts none of the archive's numbers: every stated size, offset and entry count is checked against the file's real size and fixed limits before anything is allocated; entries that share bytes are refused, as is an entry that inflates past the size it states (a zip bomb) and an export whose conversations inflate past 8 GiB in all. An import opens only once its first file is read; if a later file fails, what came in is kept and nothing is removed. It runs in the worker's own thread, so other calls wait for it; it is not proven at the size of a real account of several years.

## Permissions

None of its functions are for agents: chat-history calls `describe` and `import`, and the storage worker's upload event runs `on-export-uploaded`. `chat-history-chatgpt::on-config-change` re-reads the settings.

## Observability

Each invocation is one wide event: for an import, the export's name and the counts, never a title or a message. The export's bytes come down from storage through a signed address straight to a temporary file, so they never pass through a function's input, output or trace. The worker sets `III_DISABLE_TRACE_PAYLOADS=1` whatever its environment says, so no input or output of its functions reaches the engine's traces.
