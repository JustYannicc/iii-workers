# markdown-notes

A person's notes, Markdown files in a folder, held by the engine as a Git repository. The folder can be an [Obsidian](https://obsidian.md) vault, and works without the app: agents read, search, follow links and tags in it, write to it and go back through its history, and each device's Obsidian syncs with it through a plugin that is itself an iii worker. What a person sees in Obsidian (search, backlinks, the graph, tags, the daily note, version history, sync status) has a function, so an agent sees the same.

The vault is a folder on the machine the worker runs on, named in the `folder` setting. On first use the worker makes it a Git repository with a `main` branch and is its only writer from then on: every change, an agent's or a device's, is a commit. A folder that already holds another Git repository is refused, never taken over. Files and folders whose name starts with a dot (`.obsidian`, `.trash`), symlinks and nested repositories are never part of the vault. The worker needs the `git` binary, 2.38 or later.

## Install

```sh
iii call compose::add worker=markdown-notes
```

The machine it runs on needs the `git` binary, 2.38 or later, and the vault folder.

### If it ran as `obsidian` before

Until January 2027 this worker was called `obsidian`. The notes, their history and the bin stay in the vault's folder, but the settings go by the worker's name, and the old entry is not read any more. Copy it whole, before the worker starts under its new name for the first time:

1. Take the old worker off (`compose::remove`), so that two workers never write in one folder.
2. Read the old settings: `iii call configuration::get --json '{"id":"default-obsidian","raw":true}'`.
3. Write all of them at once, with that `value` as `initial_value`: `iii call configuration::register --json '{"id":"default-markdown-notes","name":"markdown-notes","description":"Copied from default-obsidian","schema":{},"initial_value":{…}}'`. Read the new entry back and compare the two.
4. Add the worker, and update the plugin on every device: one built before does not find the worker.

Setting only `folder` is not enough. Every other setting would be back at its default: with a longer `binDays` before, notes a person deleted more than 30 days ago would be erased for good within the hour, agents would write anywhere instead of in their folder, and the excluded folders would be read.

## Quickstart

Point the worker at the vault folder first (see Configuration), then:

```sh
iii call configuration::set id=default-markdown-notes value='{"folder":"/srv/vault"}'

iii call markdown-notes::search query="weekly review" limit=5
# { "matches": [ { "path": "Projects/Weekly review.md", "title": "Weekly review", "modified": "2026-12-07T18:02:11.000Z",
#   "size": 2048, "unchecked": false, "lines": [ { "line": 1, "text": "# Weekly review" } ] } ], "total": 1 }

iii call markdown-notes::daily::append text="Called the plumber"
# { "path": "2026-12-08.md", "created": true, "size": 19, "commit": "6f1c…" }

iii call markdown-notes::history path="2026-12-08" limit=1
# { "entries": [ { "commit": "6f1c…", "author": "Agent", "message": "markdown-notes::daily::append 2026-12-08.md", … } ] }
```

## Configuration

Entry `default-markdown-notes` in the default Compose namespace (`markdown-notes` when started directly). Change it with `configuration::set` (or by editing the engine's `config/default-markdown-notes.yaml`); the next call uses the new value, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `folder` | empty | Absolute path of the vault folder on the machine the worker runs on. Until it is set every function fails with `FolderNotSet` |
| `agentName` | `Agent` | The name an agent's changes carry in history |
| `agentsFolder` | empty | Empty: agents make notes anywhere, and none is marked. With a name, such as `Agents`: the folder agents make their own notes in; see [The agents' folder](#the-agents-folder). With another name later, the notes in the old folder are no longer marked |
| `maxFileBytes` | `52428800` | The largest file a device may push, in bytes; a larger one is refused and stays on the device. The plugin itself sends none above 8 MiB, so a higher value changes nothing for it |
| `excluded` | `[]` | Folders left out of list, search, graph, tags and the notes scanned for backlinks, such as `Templates` |
| `format` | `plain` | How notes are kept. `plain`: any Markdown. `knowledge`: in the [Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format), with marks for who wrote a note and who checked it; see [The knowledge format](#the-knowledge-format) |
| `personName` | `me` | The name in a note the person has checked, as `human:me` |
| `binDays` | `30` | How long a note the person deleted on a device can still come back before it is erased; a smaller number erases what is older within the hour. See [Deleting for good](#deleting-for-good) |
| `dailyFolder` | empty | The folder daily notes are in, such as `Daily`; empty for the top level. Set it as in Obsidian's own Daily notes options, or agents and Obsidian use different notes |
| `dailyFormat` | `YYYY-MM-DD` | A daily note's name: `YYYY`, `YY`, `MM`, `M`, `DD`, `D`, other characters as they are (`/` makes folders), letters in `[brackets]`. Month and weekday names (`MMMM`, `dddd`) are refused. Match the Date format in Obsidian's Daily notes options |
| `timeZone` | `UTC` | Which day is today for the daily note, as an IANA name |
| `searchLimit` | `20` | How many notes `markdown-notes::search` returns when the call does not say |

```json
{
  "id": "default-markdown-notes",
  "value": {
    "folder": "/srv/vault",
    "dailyFolder": "Daily",
    "timeZone": "America/Chicago"
  }
}
```

## Where it sits in iii

iii ships no worker for a person's notes, and none of the stock workers can hold a vault: `worktree` runs Git for agents' branches and has no outside clients, `storage`'s local backend stores objects under hashed names and sees only its own writes, `state` holds small values, `memory` keeps its own records, `openwiki` builds pages from a code repository. The seam that would let `memory::recall` find notes is proposed in [docs/upstream.md](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md).

## Functions

What a person sees in Obsidian, and the functions that show it:

| Function | Input | Returns | Fails with |
| --- | --- | --- | --- |
| `markdown-notes::list` | `{ "folder"?, "limit"? }` | `{ "notes": Note[], "total" }`, newest first | `BadPath` |
| `markdown-notes::contents` | `{ "folder"?, "limit"? }` | `{ "folders": { "path", "notes" }[], "notes": { "path", "title", "type", "description", "unchecked" }[], "total" }` |  |
| `markdown-notes::search` | `{ "query", "limit"? }` | `{ "matches": (Note & { "lines" })[], "total" }` |  |
| `markdown-notes::read` | `{ "path" }` | `Note & { "content", "properties", "tags", "links", "unresolved", "revision" }` | `BadPath`, `NoteNotFound` |
| `markdown-notes::backlinks` | `{ "path" }` | `{ "path", "backlinks": (Note & { "lines" })[] }` | `BadPath`, `NoteNotFound` |
| `markdown-notes::graph` | `{ "path"?, "depth"? }` | `{ "notes", "links": { "from", "to" }[] }` | `BadPath`, `NoteNotFound` |
| `markdown-notes::tags` | `{}` | `{ "tags": { "tag", "notes" }[] }` |  |
| `markdown-notes::daily::read` | `{ "date"? }` | `Note & { "content", "revision" }` | `NoteNotFound` |
| `markdown-notes::history` | `{ "path"?, "limit"?, "before"? }` | `{ "entries": { "commit", "parents", "author", "time", "message" }[], "more" }`. When `more` is true, pass the last entry's `commit` as `before` with the same `path` to read older changes. | `BadPath` |
| `markdown-notes::changes` | `{ "from"?, "to"? }` | `{ "changes": { "path", "change" }[] }` | `RevisionNotFound` |
| `markdown-notes::conflicts::list` | `{}` | `{ "conflicts": { "conflict", "author", "time", "missing", "paths" }[] }` |  |
| `markdown-notes::bin::list` | `{}` | `{ "notes": { "path", "also", "deleted", "by", "name", "goes", "versions", "check" }[] }`, the last deleted first |  |
| `markdown-notes::versions::list` | `{ "path" }` | `{ "path", "also", "versions", "check" }`: what `markdown-notes::versions::forget` would take | `BadPath`, `NoteNotFound` |
| `markdown-notes::devices` | `{}` | `{ "devices": { "device", "name", "seen", "revision" }[] }` |  |

What a person does, as writes (each a commit, so `markdown-notes::restore` undoes it):

| Function | Input | Fails with |
| --- | --- | --- |
| `markdown-notes::create` | `{ "path", "content" }` | `BadPath`, `NoteExists`, `AgentsFolder` |
| `markdown-notes::append` | `{ "path", "text" }` | `BadPath`, `NoteNotFound` |
| `markdown-notes::daily::append` | `{ "text", "date"? }` | `BadPath` |
| `markdown-notes::edit` | `{ "path", "content", "revision" }` | `BadPath`, `NoteNotFound`, `RevisionNotFound`, `Conflicted` |
| `markdown-notes::move` | `{ "path", "to" }` | `BadPath`, `NoteNotFound`, `NoteExists`, `AgentsFolder` |
| `markdown-notes::delete` | `{ "path" }` | `BadPath`, `NoteNotFound` |
| `markdown-notes::restore` | `{ "path", "revision" }` | `BadPath`, `NoteNotFound`, `RevisionNotFound` |
| `markdown-notes::conflicts::resolve` | `{ "conflict", "choices": { "path", "keep", "text"? }[] }` | `BadPath`, `ConflictNotFound`, `ChoicesIncomplete` |

Each write returns `{ "path", "created", "size", "commit" }` (the resolution `{ "commit", "paths" }`). A `Note` is `{ "path", "title", "modified", "size", "unchecked" }`. Each write refuses a field it does not take, by its name (`it takes no field day`), and changes nothing. Every function can also fail with `FolderNotSet` (the setting is empty) or `FolderUnavailable` (the folder or Git failed; it carries an error code, never the folder's content, and `landed` when the change is made all the same).

### The agents' folder

Unless `agentsFolder` is set, agents make and change notes wherever they belong, and the history says who made each version. For someone who wants what agents write kept apart, since it sounds as sure as what a person knows, the setting names a folder for it. The worker's writes are the agents' door, and with a folder set these rules hold for every caller of them:

- **`create` and `daily::append` make notes only in the folder.** `create` elsewhere is refused with `AgentsFolder` (`reason: "new"`); a day an agent logs is the agents' own note for that day, and the person's daily note stays as it is.
- **`move` never crosses the folder's edge,** in either direction (`"out"`, `"in"`). Only the person takes a note out, in Obsidian or on the disk, and that is how they say it is theirs now.
- **`list`, `search`, `read`, `backlinks` and `daily::read` say `unchecked: true` for what is in it,** by the note's place alone. Nothing in a note's text changes that, and a path that leads through a symlink is refused, so a note has one place. `graph`, `history`, `changes` and `conflicts::list` give paths only: there the folder's name says it.

It keeps apart what agents make. It does not keep them from the person's own notes: `append`, `edit`, `delete`, `restore` and `conflicts::resolve` work there too, each as a commit in the agent's name. A program that can write to the folder on the disk is not held by any of this; its change is in the history as one made by hand, without a name.

### Deleting for good

A deleted note stays in the history, so it can come back. Two functions end that, each only on the person's approval of exactly that call ([person-approval](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)):

| Function | Input | What it erases | Fails with |
| --- | --- | --- | --- |
| `markdown-notes::bin::erase` | `{ "path", "also", "by", "versions", "check" }`, as `markdown-notes::bin::list` has them | A deleted note: every version, under every name it had | `BadPath`, `NoteNotFound`, `NoteChanged`, `NeedsPersonApproval` |
| `markdown-notes::versions::forget` | `{ "path", "also", "versions", "check" }`, as `markdown-notes::versions::list` has them | Every older version of a note, which stays as it is now | `BadPath`, `NoteNotFound`, `NoteChanged`, `NeedsPersonApproval` |

Each returns `{ "path", "erased", "kept" }`: how many texts went, and how many stay because another note has or had exactly the same one, or a waiting conflict needs it.

- **The person says yes to what they read.** The call carries every other name the note had (`also`), who deleted it, how many versions go, and a `check` that stands for exactly those names and texts. The line shows the names, those the person gave first, so a note an agent moved or wrote again elsewhere is still asked about by the name the person knows. When any of it is not so, or not any more, the call fails with `NoteChanged` and erases nothing.
- **Which note a text belongs to.** A note is followed through its moves. One that was deleted and comes back somewhere else counts as the same note only when its text has more than 200 bytes: two notes made from one template stay two. A deleted note whose texts are all another's is a copy, and goes along when that one is erased; `also` names it.
- **What goes by itself.** Only a note the person deleted on a device, `binDays` after that; the worker looks when it starts and every hour. What an agent deleted, or what disappeared from the folder on the disk, stays until the person has it erased: an agent could otherwise empty the vault, and some weeks later nobody would have said yes to it.
- **How.** The text is taken out of the repository, loose or packed. The commits stay, so the history still says that a note of that name was there and when it changed, and every revision and device goes on. `git gc` and `git fsck` report the missing texts from then on; the worker runs neither. It goes on without a text only when that list names it: any other missing object is an error, as before.
- **It does not come back.** The ids of erased texts are kept in `.git/obsidian-erased`. A device that sends one again is refused with `BadPath`, and keeps the file. After putting back an older copy of the vault, put the newer `obsidian-erased` beside it: the texts go again at the next start.
- **A change made on an erased version,** by a device that was away, waits as a conflict instead of being merged.
- **What it does not reach:** chats that read the note, the model's provider, a device's own trash and file recovery, and backups until they expire. The name of the note stays in the history, and so does the id of each text, a SHA-1 of it: someone with the repository can check a guess against it, so change a password that was in a note.

- **Paths** are relative to the vault, `.md` optional; `read`, `backlinks` and `graph` also take a note's name as in a `[[link]]`. Paths compare as the disk does, in any case and either Unicode form. A path that leaves the vault, through `..` or a symlink, or names a hidden file is refused with `BadPath`.
- **What an ignore rule names stays out of the vault.** A file named by a `.gitignore` in any folder, by `.git/info/exclude` or by an excludes file is not in the history, goes to no device and is not shown as a note. A write onto such a path is refused, since what it replaced could not be brought back; taking the rule away brings the file in. A note that was in the vault before the rule came stays in it, and can be restored after it was deleted, as long as nothing else is at its path by then. Any other write puts a note there only with a text the history already holds, as moving it back does, and settling a conflict with the text that is chosen or given. Hidden files stay out whatever a rule says.
- **While a file of ignore rules cannot be read, nothing new comes in below it.** Git goes on without one it may not read, or a `.gitignore` that is a symlink, and what it names would then be in the history and on every device for good. So a new file in its folder stays out, and a write that would add one there is refused with `BadPath`, naming the file. The notes the vault has go on, and none leaves it because it is gone from the folder: a note renamed or deleted by hand keeps its place, on the devices too, until the rules can be read. The worker's log names the file once per start; a `.gitignore` that is a symlink holds the vault back until it is a plain file, and so does a folder with notes that the worker cannot enter. On a Mac, a rule with an accent has to be written as one character: Git takes one written apart for another name.
- **Nothing the history does not hold is ever replaced.** A write is refused with `BadPath`, before anything lands, when a file an ignore rule names, a hidden file, a symlink, another Git repository or a file the worker cannot read is in its way, inside a folder whose place a note would take included. A file that cannot be read stops only itself. So does one whose name is not UTF-8, as an old archive can leave it on Linux: no device could hold that name, so the file stays out, a folder of such a name counts as empty, and the worker's log names either. A write into a folder the worker cannot reach is a `BadPath` too. A note named like a folder of notes is refused too, and so is one in a folder named like a note. When that happens on two sides of a conflict, the note of the side that is chosen is kept beside the folder, as `<name> (conflict <id>)`, and `markdown-notes::conflicts::resolve` answers where.
- **The history holds the files' own bytes.** Git's text conversions (line endings, `$Id$`, filters, encodings) are off, whatever a `.gitattributes` says. A vault from before may have converted text in its history: the first call then reads every file once more and commits what differs as it is on disk, as "Keep the files as they are on disk". The converted text stays in the history as the version before, and the devices get the files as they are.
- **Settling a conflict changes only what was asked.** A device sends again whatever of a push does not clash, so only the files that clash wait, and nothing else comes along when they are settled, however much later. An agent's change that waits is kept whole, such as both halves of a move. `missing` says which side has no such note, since choosing that side leaves it out. A choice made in Obsidian is recorded as that device's. `ChoicesIncomplete` says what is `missing` and which choices are `wrong`, each with why: a `keep` of `text` without a text, a text beside another `keep`, two different choices for one note, a choice other than `vault` for a note that is not in the conflict, `write` for one the change has nothing for any more, or a text for one in a folder whose name is a note by now. Nothing is settled then.
- **A change to a note renamed elsewhere follows the note** while the two do not clash. When they do, the conflict names the note as the side that changed it does. A note renamed on both sides, to two names, ends up under both.
- **A change that is made says so.** When a write has landed but the folder on disk could not follow (a file edited in the same moment, a folder that cannot be written), it fails with `FolderUnavailable` and `landed`, the revision that has it. Do not send it again: the next call brings the folder along.
- **Links and tags are read as Obsidian reads them**: `[[Name]]`, `[[Folder/Name|label]]`, `[[Name#heading]]`, embeds and Markdown links; a name means the exact path, else the note beside the linking one, else the shortest path. Tags come from the `tags` property and from `#tags` in the text; `#project` in a search finds `project` and `project/…`.
- **An edit is a change to the revision it was read at** (`revision` from `markdown-notes::read`). Changes made since to other lines are kept; a change to the same lines lands nothing and fails with `Conflicted`, and waits in `markdown-notes::conflicts::list` until a person resolves it, keeping the vault's version, the conflicting one, or new text. Both sides stay in history.
- **Every change is a version, also one made past the worker.** An agent's shell, an editor or a script writes into the folder without asking the worker. It looks at the folder about once a second, less often in one so large that a look takes long, and what is different becomes a commit. When a look fails, the next one comes half a minute later, and later each time, up to a quarter of an hour. Two changes of one file between two looks are one version. The other way round, something private that stood in a note for a few seconds only is a version too, until the person has it erased ([Deleting for good](#deleting-for-good)). The history lies in `.git` inside the folder: a program that may delete the folder may delete that too, and only a backup helps then.
- **Git here takes only the worker's own settings:** not the machine's or the user's, and in the vault's `.git/config` only what `git init` and the worker write, and `core.excludesFile`. Every command names that `.git`, so git never looks for a repository, and one inside the folder is never looked into. A vault with another setting there, or whose `.git` is no folder of its own, is refused with `FolderUnavailable` (code `git-settings`), which names it, and nothing is changed; `git config --unset` takes a setting out. Its hooks do not run.
- **The folder follows `main` without ever being reset.** The worker records which commit the folder was last brought to (`refs/obsidian/folder`). Before each write, what differs from it (a change made in the folder by hand, outside the worker) is committed and merged like any write, and the folder is then moved to `main` with a two-tree `read-tree`, which leaves untouched files alone and stops rather than overwrite a file edited meanwhile. A change made in the folder is recorded there before it lands, so a process stopped anywhere in between leaves nothing behind that the next look or write does not finish.
- **Who changed what** is in history: an agent's changes carry the `agentName` setting and the function that made them, a device's its name.

## The knowledge format

With `format` set to `knowledge`, what agents write is kept in the [Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format), version 0.3: a Markdown file for each thing worth knowing, with a header that says what it is, who wrote it and who has checked it.

```markdown
---
type: Person
title: Ana
description: My sister.
generated: { by: "agent:Agent", at: "2027-01-02T10:00:00.000Z" }
verified: { by: "human:me", at: "2027-01-02T11:00:00.000Z" }
---

Birthday: 9 March.
```

- **A note an agent makes or rewrites says its `type`,** any word. One without, or with a header that not every reader would read alike (a key twice, YAML aliases), is refused with `NotInFormat`. A day's note made by `daily::append` gets a header by itself.
- **The worker writes `generated` and `verified`, never the agent.** What an agent writes there is replaced. A change by an agent makes the note unchecked again; the earlier check stays in the header, as one from before the change. Where Git put a text together, after an edit of an older version or a settled conflict, the marks are set on the result before it lands, so no version ever shows a person's check on an agent's words.
- **Only the person says that they have checked a note,** with a button on the worker's page, and only for the version they see there. `unchecked` in `list`, `search`, `read`, `backlinks` and `daily::read` follows from it.
- **A text brought back or moved stays as it was,** its marks included: they were made on exactly that text.
- **What the person writes themselves gets no mark,** on a device or in the folder, and is never refused.
- **`contents` says what is in a folder:** each note's title, type and description, and the folders below. It is put together for each call. The format's `index.md` with such a list is not written: it would keep words of a note that is later erased for good. The top folder gets an `index.md` that says the version of the format and nothing else. `index.md` and `log.md` are not notes here, and agents cannot write them.
- **It is a record, not a lock.** A program that can write in the folder itself can write any mark. What holds is the history: it says who made each version.

Turning it on changes no note that is there: a check an agent wrote into a note while `format` was `plain` counts from then on, so look through older notes that say `verified` first. Turning it off leaves the headers in the notes.

## Device sync

Each device's Obsidian runs a plugin that connects to the engine as an iii worker (`iii-browser-sdk`, on laptop and phone alike). Only the plugin calls these:

| Function | What it does |
| --- | --- |
| `markdown-notes::sync::hello` | A device announces its id and name; returns the vault's revision |
| `markdown-notes::sync::changes` | The files changed since the revision the device has, in pages, each with its blob id |
| `markdown-notes::sync::read` | A file's bytes at a revision: UTF-8 text whole, else base64 in parts |
| `markdown-notes::sync::push` | The device's edits as one operation on the revision it edited: landed, merged with changes since, or kept as a conflict; with the operation's own commit |
| `markdown-notes::sync::status` | What became of an operation whose answer was lost |

A push is committed and recorded under its operation id, with a fingerprint of the request, before anything lands, so retrying the same id returns the first result and never applies the edits twice; the same id with other edits fails with `OperationReused`. A device with nothing yet pushes with `base: null`, which means an empty start that shares no history with the vault, so a note both sides have meets as a conflict, never an overwrite, whatever the vault started with. A pushed path is taken as the device wrote it and spelled as the vault already spells it in any case or Unicode form. Files above `maxFileBytes` fail with `FileTooLarge`. `markdown-notes::sync::changes` pages against one revision: pass the first page's `head` back as `to` with the cursor. After every change lands, the worker calls `markdown-notes-device::<device>::on-head` on every other device it knows, in the background: a hint to pull. iii delivers such calls at most once and a sleeping phone misses them, so a device also compares its revision with the vault's whenever it connects or comes back.

How a device reaches the engine and how the engine knows which device is calling is the deployment's: a device off the server connects through iii's `rbac-proxy` with a sign-in per device. Until that exists, the device's id is what it says.

## The Obsidian plugin

`plugin/` holds the plugin each device runs, "Vault sync for iii" (`iii-vault-sync`). It is a device of the vault above: it connects to the engine as an iii worker with `iii-browser-sdk`, calls `markdown-notes::sync::*`, and offers `markdown-notes-device::<device>::on-head`. It uses Obsidian's public API only and needs no Node on a phone, so the same build runs in Obsidian on desktop and on mobile.

**On a computer it connects as a program, not as a page.** A page's WebSocket names the page that opened it (`Origin: app://obsidian.md`), and an engine from 0.28.1 refuses pages on its worker port, since any site a person visits could otherwise connect as a worker; its `allowed_origins` takes only `http` and `https` addresses, so Obsidian cannot be listed there, and `"*"` would let every page in again. The plugin therefore opens its socket with `ws` over the Node that Obsidian's desktop app has, and names no origin, as iii's native SDKs do. That is also why a plain `ws://` address on another machine works there, and why a `wss://` address needs a certificate Node knows, not one trusted only by the system. It asks the engine every 20 seconds whether it is still there, so a connection that died while the computer slept is made again. A phone has no Node: its web view names an origin, so a phone connects through a listener with a sign-in (iii's `rbac-proxy`), never straight to the worker port.

```sh
pnpm --filter markdown-notes build:plugin
# plugin/dist/main.js and plugin/dist/manifest.json
```

The build bundles the plugin for a browser and then proves it: the bundle is loaded with a browser's globals and a `require` that refuses every module but `obsidian`, its text may name no Node built-in but those of `ws`, which nothing asks for until the desktop app connects, and the sync core, bundled the same way, runs a whole sync in that context against an in-memory vault, its pushed bytes and blob ids checked against Node's own SHA-1. To try it, copy `plugin/dist/` into a vault's `.obsidian/plugins/iii-vault-sync/` and turn it on; its settings take the engine's address, the device's name and its id. What it keeps between runs is kept per engine address (trailing slashes left out) and device id, written by one writer at a time; saved data it cannot read, or a `data.json` Obsidian could not parse, is never written over, and nothing syncs until it can be read. A change to the address or id is moved to once typing has stopped for a moment, so a half-typed one is never connected to; the move waits for a running sync to finish, moves apply in order, no sync starts until the last one is connected, and none opens once the plugin is turned off. A sync keeps the address and id its connection was opened with.

What it does on each sync, one at a time:

- **The files on the device are the queue.** The plugin keeps, per file, the blob it last agreed on with the vault and the revision that holds exactly that blob. A file that differs from it was edited on the device and is pushed on that revision; a file that still matches takes the vault's version. After a push lands, its files are agreed on at the push's own commit (`commit` in the answer), not at the merge, and are compared with the vault's tree on the next pull, so text another device merged in arrives (even when the merge left the vault unchanged) and a word typed meanwhile is pushed against what this device really had. A file new on the device is pushed with `base: null`, so a note the vault also has meets it as a conflict.
- **It never deletes and never overwrites an edit.** A file the vault deleted goes to Obsidian's trash, and only while it is still what the plugin last saw. A download is written only while the file is still what the plugin last saw: text through `Vault.process`, against the editor's text, when both sides are UTF-8 (a byte order mark kept); other bytes go to Obsidian's trash folder as a copy, the file is checked again (the same file at the same path, with the same bytes), and only then replaced. Writes and trashes are recorded before they are made, 64 to a save, and one a run cut short left behind is settled by what the file then is, so it is never taken for an edit or a delete made here. Every file a pull touches, and every file it could not settle (the file changed here, or a download failed), is compared with the vault's own tree at every pull until the pull that settles it is saved: a pull cut short leaves nothing missing, and the plugin keeps no copy of what the vault had, so nothing it acts on can be stale. What is left is a moment no API closes, between the last check and Obsidian acting: a note changed in it while being moved to the trash is in the trash; a file that is not text, changed in it by another app while being replaced, loses that change, and the copy in the trash folder holds the version before it.
- **A file the device cannot take does not stop the sync.** One the vault will not hand over (a name made by hand in its folder that it refuses), one larger than the device takes (its setting, at most 8 MiB), and one Obsidian fails to write are named in a notice and passed over, and the rest of the pull and the push go on. The first two are tried again when the vault's version changes, a failed write on every sync.
- **A conflict waits on the device.** A notice says so, the status bar counts the files that wait, and the command "Show waiting conflicts" offers a choice for each: the vault's version or the other one, or to leave the note out where a side has deleted it. Files pushed together with one that conflicts go again at once without it. The note stays as the device has it and is not pushed again until the conflict is resolved (`markdown-notes::conflicts::resolve`). Then, if the note is still what was sent, the vault's resolution replaces it (the device's version is a parent of the resolution); if it was edited while waiting, the edit is pushed on top of the resolution instead.
- **A lost answer is settled, not repeated.** A push is recorded as pending before it is sent. After a restart the plugin asks `markdown-notes::sync::status`: what the vault knows is settled from its record, once the record's commit is seen to hold what was sent, and a push it does not know as landed is sent again, exactly as it was and under the same id, while the files are still what was sent (and none of them now shares its name with another file here), so it lands once.
- **A refusal stops one file, not the sync.** A push the vault refuses for good (`FileTooLarge`, `BadPath`, `RevisionNotFound`) is not sent again as it was: it goes again file by file (on a revision the vault does not have, as new files, which meet the vault's copies as conflicts), and a file refused alone stays on the device, named in every notice, until it changes, goes, or the vault comes to hold the same; it is also tried once more after each start, since a refusal can pass, as when an ignore rule is taken away. An operation id the vault already knows with other edits (`OperationReused`) drops that push, and its files go again under a fresh id. The vault's folder being unset or away is no refusal: the push waits and goes again.
- **A file is its name as the vault compares it.** The vault compares paths as most disks do, in Unicode NFC and ignoring case (composed again after lowercasing), and the plugin keeps everything by that identity, reading each file's spelling from the device's files when it needs one: a download is read by the vault's spelling and written to the device's, a file deleted under one spelling and made again under another is one change, and a file renamed here only in case stays the same file, never sent as a delete and an add; nor is a file renamed, removed or made again while a push is being filled, which waits for the next run.
- **When it syncs:** on connecting, on every hint, when Obsidian comes back to the front, and five seconds after the last edit; on the command "Sync now", and by itself after a sync that failed: five seconds later, then twice as long each time, at most five minutes.
- **What it leaves alone:** hidden files and folders (`.obsidian`, `.trash`); files above 8 MiB, since a push carries a file whole inside one message; and two files that differ only in case, which the vault cannot tell apart: neither is pushed, written, put aside or given a resolution until one goes. It names them in a notice. Each file goes as text or base64, whichever is smaller once JSON escapes it, and is read as it is added to a push, the push sent as soon as the next file would not fit (100 files or 12 MiB as sent), so a device holds one push at a time; a file grown past the limit since the scan is named too.

`pnpm --filter markdown-notes live:plugin` proves it on `pnpm engine`: with the worker running on a throwaway folder, two throwaway devices, each the plugin's sync core over its own connection with files in memory, sync a note, follow each other on the hint alone, and merge edits to different lines.

## Console page

A **Notes** page in iii's console: every note with who changed it last, and for each one its versions under all the names it had, what each said, and **Bring back**. That makes a new version with the old text, in the person's name (`iii` in the history), so what it replaces is not lost; a deleted note comes back where it was, unless another one has taken its place. The page reads again on every `markdown-notes::on-change`. It is drawn with Dashboard Blocks from [`console-blocks`](https://github.com/JustYannicc/iii-workers/tree/main/packages/console-blocks) inside iii's frame; `pnpm --filter markdown-notes build:ui` builds it into `ui/dist`. Only the page may call `markdown-notes::page::*`; an agent has `markdown-notes::history` and `markdown-notes::restore`.

## Events

| Event | When |
| --- | --- |
| `markdown-notes::on-change` | The vault moved to a new revision, whoever changed it, and once after each start of the worker: `{ "head" }`. At least once while observed, never what changed or where: `markdown-notes::changes` tells that |

## Permissions

Reads and writes may run without approval: a write changes only the person's own notes, and what they were before stays in the vault's history. The device functions are for devices: agents may not call them, and `agent-guard` denies `markdown-notes::sync::*` by default. `markdown-notes::on-config-change` re-reads the settings when the configuration worker reports a change; agents may not call it.

What comes back, and what does not:

- **A note that was changed, moved or deleted** comes back with `markdown-notes::restore`, from any revision in `markdown-notes::history`, as long as nothing the vault does not hold is at its path by then.
- **The side of a conflict that was turned down** too: `markdown-notes::history` of the note lists both versions and the choice, and `markdown-notes::restore` takes any of them as the revision.
- **A file that is not a note**, such as an image, can only be changed or deleted by a device, by hand in the folder, or when a conflict about it is settled. Its versions are in the history as well, but `markdown-notes::restore` takes notes only: the console page brings such a file back.
- **What the vault does not hold is never replaced or deleted** by a write: a file an ignore rule names, a hidden file or one the worker cannot read makes the write fail. Nothing here could bring it back, so it is left alone.
- **What a device has not pushed yet** is on that device only. The vault knows nothing of it, so no function here can lose it or bring it back.
- **The history itself** is the `.git` folder in the vault folder. No function shortens it, and a backup of the vault folder without it holds only the notes as they are now.

## Observability

Each invocation is one wide event in the engine's logs (`engine::logs::list` with the call's trace id) under `notes`: the path, the revision or commit, counts, the device and operation of a push, and for a write `effect: "write"` and which function wrote. A note's text, a push's bytes and a search's words are never on it. The worker also turns off the SDK's copying of every function's input and output into traces (`III_DISABLE_TRACE_PAYLOADS`), which here would be the notes themselves; it sets this itself, whatever the environment says. The commit on the event names the change in `markdown-notes::history`.

## Limits

Every read reads the working tree; `markdown-notes::search`, `markdown-notes::backlinks`, `markdown-notes::graph` and `markdown-notes::tags` read every note. That is quick for thousands of notes and slow for hundreds of thousands; there is no index. A file is pushed whole in one call, up to `maxFileBytes`.
