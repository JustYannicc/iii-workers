# chat-history-chatgpt

ChatGPT as a source of [`chat-history`](https://github.com/JustYannicc/iii-workers/tree/main/workers/chat-history): it reads the data export a person asks ChatGPT for, from a bucket of iii's [`storage`](https://github.com/iii-hq/workers/tree/main/storage) worker, and hands the conversations to chat-history's index, which searches them. An export uploaded to the bucket is imported by itself.

## Install

```sh
iii call compose::add worker=chat-history
iii call compose::add worker=chat-history-chatgpt
```

It needs `storage` with a bucket for the exports, `chat-history` unless the settings name another: add it to `storage`'s configuration (a `local` bucket keeps the files on the engine's host).

## Quickstart

In ChatGPT, open Settings → Data controls → Export data. The export arrives by email as a zip. Upload it to the bucket under `chatgpt/` (with `storage::presignUrl` and `method: "PUT"`, or anything that writes to the bucket): the upload is imported. Then:

```sh
iii call chat-history::status
# { "sources": [ { "source": "chatgpt", "conversations": 812, "lastImport": { "file": "….zip", … }, "running": { "route": "export", "waiting": ["….zip"], … } } ], … }

iii call chat-history::search query="sourdough starter"
```

`iii call chat-history::import` imports the newest export by hand, or `file=<name>` one of those it lists under `waiting`, unless it was uploaded before the one last imported. By hand, import the parts of a split export in the order they were uploaded: an earlier one is refused after a later one.

## Configuration

Entry `default-chat-history-chatgpt` in the default Compose namespace (`chat-history-chatgpt` when started directly).

| Setting | Default | What it does |
| --- | --- | --- |
| `bucket` | `chat-history` | The storage worker's bucket the exports are uploaded to |
| `prefix` | `chatgpt/` | Where in the bucket ChatGPT's exports go. Keep nothing else there: every `.zip` and `.json` under it counts as an export, and forgetting all chat history deletes them all. Empty means the whole bucket |
| `importOnUpload` | `true` | Import an export as soon as it is uploaded under the prefix; a whole export also removes from the index what ChatGPT no longer has ([The export](#the-export)) |
| `deleteAfterImport` | `true` | Delete the export file once all of it is imported, with the pictures and files in it, which the index does not keep; one with entries it could not read stays. The import's answer says how many such files there were (`notKept`) |
| `batchSize` | `50` | Conversations per `chat-history::ingest::add` call |

## Functions

| Function | Does | Fails with |
| --- | --- | --- |
| `chat-history-chatgpt::describe` | How it reaches ChatGPT (an export), and the exports it holds |  |
| `chat-history-chatgpt::import` | Reads an export and hands it to chat-history's index; given `notBefore`, refuses one uploaded before it | `ImportFailed`, `OlderExport` |
| `chat-history-chatgpt::forget-exports` | Deletes every export the bucket holds under the prefix; `chat-history::forget-all` calls it | `ImportFailed` |
| `chat-history-chatgpt::on-export-uploaded` | Imports an export when the storage worker reports its upload |  |

All four are internal: people and agents use chat-history's functions, which call these.

## The export

A zip of `conversations.json`, or in larger exports `conversations-000.json`, `conversations-001.json` and on, read one after another; a single conversations `.json` is read too. Each conversation is a tree of messages (an edited message or a regenerated answer starts a branch), and only the branch last seen is kept. A whole export removes from the index what ChatGPT no longer has; a lone part of a split export, or an export with entries this worker cannot read, removes nothing.

**Why an export.** ChatGPT's own apps search chats through chatgpt.com's undocumented endpoints, signed in as the person. OpenAI offers no API, connector or MCP server for another program, and its terms of use forbid "automatically or programmatically extracting data". The export is the route OpenAI provides. So this source cannot rename, archive, delete or share a conversation in ChatGPT; a live source acting in the person's own session would be another worker behind the same layer, and a choice about their account.

**Limits.** A conversations file is read whole, so one over about 512 MB fails as too large to read in one piece; a split export's files are read one at a time, and each goes to the index before the next is read. The zip reader trusts none of the archive's numbers: every stated size, offset and entry count is checked against the file's real size and fixed limits before anything is allocated; entries that share bytes are refused, as is an entry that inflates past the size it states (a zip bomb) and an export whose conversations inflate past 8 GiB in all. An import opens only once its first file is read; if a later file fails, what came in is kept and nothing is removed. It runs in the worker's own thread, so other calls wait for it; it is not proven at the size of a real account of several years.

## Permissions

None of its functions are for agents: chat-history calls `describe` and `import`, and the storage worker's upload event runs `on-export-uploaded`. `chat-history-chatgpt::on-config-change` re-reads the settings.

## Observability

Each invocation is one wide event: for an import, the export's name and the counts, never a title or a message. The export's bytes come down from storage through a signed address straight to a temporary file, so they never pass through a function's input, output or trace. The worker sets `III_DISABLE_TRACE_PAYLOADS=1` whatever its environment says, so no input or output of its functions reaches the engine's traces.
