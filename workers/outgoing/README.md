# outgoing

Lets an agent hand on a file of its own chat without putting the file's content into a call. It works in iii's own chats. Chats that another harness runs are refused. `outgoing::put` takes an attachment of the calling chat, puts a copy into one storage bucket made for this, and answers its key, SHA-256, size and name. The agent passes those to a function that sends files. That function fetches the file, checks that it is exactly the one named, and sends it or nothing.

## Install

It needs iii's `session-manager` and `storage`, and a storage bucket that holds nothing else. After `pnpm install` at the repository root, pack this worker and start the bundle on the scratch engine.

```sh
bundle="$(pnpm pack-worker outgoing)"
dir="$(mktemp -d)"
mkdir "$dir/outgoing"
tar -xzf "$bundle" -C "$dir/outgoing"
pnpm engine --with '{"worker":"package://session-manager","environment":{"III_DISABLE_TRACE_PAYLOADS":"1"}}'
pnpm engine --with '{"worker":"path://'"$dir/outgoing"'","environment":{"OUTGOING_BUCKET":"scratch"}}'
```

`scratch` is the one bucket a scratch engine has. Elsewhere, create a bucket of its own in storage first. `OUTGOING_BUCKET` in the worker's environment names it, `outgoing` when unset. It is no setting, because any caller of `configuration::set` can change a setting and the bucket decides what is deleted. **Before you use it, make sure that agents never get `storage::*`, or at least not this bucket.** The permissions iii's storage worker ships let agents list and read every bucket, and then every agent can read what any chat handed on. [`agent-guard`](https://github.com/JustYannicc/iii-workers/tree/main/workers/agent-guard) denies `storage::*` by default.

A local bucket needs storage's own HTTP listener (`providers.local.http`), since files travel over signed addresses.

## Quickstart

An agent calls it with the id of a file that was attached in its chat:

```json
{ "from": { "attachment": "a_3f2e…" } }
```

```json
{
  "key": "chats/9c1d…/0b9f7f0e-3f0c-4a55-9d3e-1c1d2f3a4b5c",
  "sha256": "5e88…",
  "size": 482113,
  "filename": "plan.pdf"
}
```

From a terminal it always refuses, since no chat made the call:

```sh
pnpm call outgoing::put '{"from":{"attachment":"a_1"}}'
# NotPut: Only an agent in one of iii's own chats can hand on a file, and this call came from no such chat.
```

## Configuration

In Compose, the default configuration id is `default-outgoing` in the `default` namespace. Outside Compose it is `outgoing`. Changes apply to the next call. Until the stored settings have been read once, `outgoing::put` refuses and nothing is deleted.

| Setting | Default | What it does |
| --- | --- | --- |
| `maxFileMb` | 45 | The largest file, in MB of 1,048,576 bytes. At most 47: session-manager answers a file as base64 in one message, and iii carries 64 MiB in one |
| `maxChatMb` | 200 | What the files of one chat may take together. Each counts as at least 1 MB, so many tiny files reach the limit too |
| `maxBucketMb` | 2000 | What the files of all chats may take together, counted the same way |
| `keepHours` | 24 | How long a file waits before it is deleted |

## Functions

| Function | Does | Fails with |
| --- | --- | --- |
| `outgoing::put` | Puts an attachment of the calling chat into the bucket | `NotPut` |

`NotPut` has a sentence for the agent and a `reason`: `no_chat` (the call came from none of iii's own chats, or the chat's record does not hold it), `not_found` (this chat has no such attachment), `too_large` (over `maxFileMb`, or over all the space a chat or the bucket has), `chat_full`, `bucket_full`, `changed` (the bytes are not the ones that were attached, or storage kept something else) or `unavailable` (session-manager, storage or its bucket is away).

## Whose file it is

The call names a file, never a chat. The chat comes from the call itself, and all of these must hold:

- The engine knows the caller's connection as iii's agent harness.
- The harness marked the call with the chat's session, which an agent cannot do.
- The chat's record in session-manager says that iii's own harness runs it. A chat that another harness runs is refused, and so is one whose record does not say.
- The chat's record holds this very call by its agent, for this attachment, with no answer yet. The harness writes a call down before it makes it.

So a call that comes straight from another worker, a console page, the command line or an MCP client is refused, and so is one `approval-gate` would make for a client outside iii's chats (`callerBound: true` tells the gate not to hold one). A call made in the chat's name from elsewhere is refused, since the chat's record does not hold it, with one exception. **While a chat's agent has such a call open, the same call made in that chat's name from elsewhere gets a key too.** A call is open until its answer is in the record, which takes as long as an approval does when one is asked for. The key alone gives nobody a file they could not read already: see [Who can read the bucket](#who-can-read-the-bucket).

When the record cannot be read for certain, as after an update of iii that changed its form, the call is refused.

The attachment is then asked for in that chat alone. A sub-agent counts as a chat of its own and does not reach its parent's files. A fork of a chat has its own copies of the files its messages show.

This trusts the engine's worker port. A program that can connect there can write to a chat's record, and while the harness is away it could take the harness's name.

## For a worker that sends files

Every file carries a note in its object metadata, under `outgoing`. It is there, and not behind a function of this worker, for three reasons: one `storage::headObject` reads it from any language, a sender does not depend on this worker running, and the note goes when the file goes. It is JSON as base64url without padding, because object stores allow only ASCII in metadata. Fields may be added without a new `v`, so skip the ones you do not know.

| Field | Holds |
| --- | --- |
| `v` | `1`. Refuse any other |
| `chat` | SHA-256 of the chat's session id, as lowercase hex. The key has it too, after `chats/` |
| `filename` | The name to show. **Never use it as a path.** Characters nobody sees and marks that turn the text's direction are spaces in it, `/` and `\` are `_`, and a name over 255 characters is cut in the middle |
| `mime` | What the upload said it is. Nobody checked it |
| `size`, `sha256` | Of the bytes, as they were read back from storage |
| `source` | `attachment`. Refuse any other you do not know |
| `at` | When it was attached, ISO 8601 in UTC |

A sender takes `key`, `sha256`, `size` and `filename` in its call, exactly as `outgoing::put` answered them, so a person's approval covers all four. It gets the bucket's name from its own environment, never from the call.

**Before the person is asked**

1. **Check the key's form** before any call to storage: `chats/<64 lowercase hex digits>/<UUID>`.
2. **Read the note** with `storage::headObject`. Refuse a file without one.
3. **Compare three things with the note:** `sha256`, `size` and `filename` are the call's. The hex in the key is the note's `chat`.
4. **Show** the name, the size and `at` from the note, and the kind from the file's first bytes, not from `mime`. A function that only describes a held call is given the arguments and not the chat, so the chat cannot be checked yet.

**After the approval, before anything leaves**

5. **Compare the chat:** the caller is `harness`, and SHA-256 of `__harness_session` in the call's metadata is `chat`. Refuse a call without it. This keeps a key that leaked into another chat from being used there. It only ever refuses and never stands in for the approval.
6. **Read the note again** and repeat step 3, since it can have been rewritten meanwhile.
7. **Read all of the file** with `storage::getObject` in ranges of at most 10 MiB, and stop once it is more than `size`. Its length and SHA-256 must be the call's. Send exactly the bytes you compared, from memory. Anything different: send nothing.
8. **Delete it** with `storage::deleteObject` once the service confirmed that it has the file. After a failure or an unclear answer leave it, so that the agent can try again.

Any worker can write to the bucket, the note included. The name, the size and the bytes are held by the call. `at` and `mime` are not, so a worker that rewrites them is not noticed. A TypeScript worker reads the note with `readNote` from `outgoing/note`.

## Who can read the bucket

Storage does not tell its callers apart. These can read, change and delete every file in the bucket:

- every worker on the engine, every page of iii's console, and anyone who can run `iii call` against it;
- whoever holds a signed address to a file, until it expires (this worker's last 5 minutes and stay between it and storage);
- whoever can read storage's data folder or the provider behind it, and their backups.

**Agents can read it too, unless you keep them out.** The permissions iii's storage worker ships let agents list and read every bucket, and a listing shows the keys that are otherwise impossible to guess. Deny `storage::*` to agents, as [Install](#install) says.

**The engine's traces can hold every file whole.** This worker keeps what it takes and answers out of them, but `session-manager` and `storage` decide for themselves: `session::get-attachment` answers the file, `session::messages-tail` the last steps of the conversation, `storage::getObject` answers it again to the sender, and `storage::copyObject` is given the note with the file's name. Set `III_DISABLE_TRACE_PAYLOADS=1` in the environment of both.

## What "gone after a day" means

- Files past `keepHours` are deleted once an hour and when the worker starts, so a file can stay up to an hour longer.
- **Nothing is deleted while this worker or storage is stopped.** It catches up at the next start.
- A sender deletes a file once it was sent. If it cannot, the hourly check does.
- Deleted means deleted from the bucket. A backup, a snapshot or a bucket that keeps old versions still has it, and so does everyone it was sent to.
- The original stays in the chat. This is a copy, and **deleting the chat does not delete it**: it stays until it was sent or its time is up.
- Only files this worker wrote are deleted, told by the form of their keys. Anything else in the bucket stays and does not count towards the limits.

## Permissions

Agents may call `outgoing::put` without approval: it copies the chat's own file inside the engine and shows it to nobody. Sending it is another function's call, and that one asks. `outgoing::on-config-change` re-reads the settings, and agents may not call it.

## Observability

Each call is one wide event with the chat's SHA-256, the source and the size. The file's name, the session id and the key are not on it.
