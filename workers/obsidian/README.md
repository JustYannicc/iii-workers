# obsidian

A folder of Markdown notes as functions: list, search, read a note with its links, find what links to a note, append to a note or the daily note, and create a note. The folder is any folder of `.md` files; an [Obsidian](https://obsidian.md) vault is the case it is written for, so links are read the way Obsidian reads them (`[[Name]]`, `[[Folder/Name|label]]`, `[[Name#heading]]`, embeds, and Markdown links to `.md` files).

The worker reads and writes plain files. It has no copy of the notes and no index of its own: every call reads the folder as it is at that moment. Keeping the folder in step with other devices (Obsidian Sync, Git, Syncthing, iCloud) is not its job; run it on a machine that has the folder, and whatever syncs that folder carries the worker's writes to the other devices.

## Install

```sh
iii call compose::add worker=obsidian
```

## Quickstart

Point the worker at the notes folder first (see Configuration), then:

```sh
iii call configuration::set id=obsidian value='{"folder":"/srv/notes/vault"}'

iii call obsidian::search query="weekly review" limit=5
# { "matches": [ { "path": "Projects/Weekly review.md", "title": "Weekly review", "modified": "2026-12-07T18:02:11.000Z",
#   "size": 2048, "lines": [ { "line": 1, "text": "# Weekly review" } ] } ], "total": 1 }

iii call obsidian::daily::append text="Called the plumber"
# { "path": "2026-12-08.md", "created": true, "size": 19 }
```

## Configuration

Entry `obsidian` in iii's configuration worker. Change it with `configuration::set` (or by editing the engine's `config/obsidian.yaml`); the next call uses the new value, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `folder` | empty | Absolute path of the notes folder on the machine the worker runs on. Until it is set every function fails with `FolderNotSet` |
| `excluded` | `[]` | Folders left out of list, search and backlinks, such as `Templates` |
| `dailyFolder` | empty | The folder daily notes are in, such as `Daily`; empty for the top level |
| `dailyFormat` | `YYYY-MM-DD` | A daily note's name: `YYYY`, `YY`, `MM`, `M`, `DD`, `D`, other characters as they are (`/` makes folders), letters in `[brackets]`. Match Obsidian's Daily notes Date format; month and weekday names (`MMMM`, `dddd`) are refused |
| `timeZone` | `UTC` | Which day is today for `obsidian::daily::append`, as an IANA name |
| `searchLimit` | `20` | How many notes `obsidian::search` returns when the call does not say |

```json
{
  "id": "obsidian",
  "value": {
    "folder": "/srv/notes/vault",
    "dailyFolder": "Daily",
    "timeZone": "Europe/Zurich"
  }
}
```

## Where it sits in iii

iii ships no worker for a person's notes, so this is a worker of its own rather than a backend of a stock one. The stock workers closest to it, read on 8 December 2026, each own their data in a form a vault cannot take: `memory` keeps short facts in its own JSON lines and slug-named rules, `openwiki` generates pages from a git repository into `state`, `storage`'s local backend stores objects under hashed names, and `ide`'s `fs::*` reads any file with a shell beside it, but knows nothing of notes or links. None of them lets another worker serve as its store. The seam that would let `memory::recall` find notes is proposed in [docs/upstream.md](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md).

## Functions

| Function | Input | Returns | Fails with |
| --- | --- | --- | --- |
| `obsidian::list` | `{ "folder"?: string, "limit"?: int }` | `{ "notes": Note[], "total": int }`, newest first | `FolderNotSet`, `FolderUnavailable`, `BadPath` |
| `obsidian::search` | `{ "query": string, "limit"?: int }` | `{ "matches": (Note & { "lines" })[], "total": int }` | `FolderNotSet`, `FolderUnavailable` |
| `obsidian::read` | `{ "path": string }` | `Note & { "content", "links", "unresolved" }` | `FolderNotSet`, `FolderUnavailable`, `BadPath`, `NoteNotFound` |
| `obsidian::backlinks` | `{ "path": string }` | `{ "path", "backlinks": (Note & { "lines" })[] }` | `FolderNotSet`, `FolderUnavailable`, `BadPath`, `NoteNotFound` |
| `obsidian::append` | `{ "path": string, "text": string }` | `{ "path", "created": false, "size" }` | `FolderNotSet`, `FolderUnavailable`, `BadPath`, `NoteNotFound` |
| `obsidian::daily::append` | `{ "text": string, "date"?: "YYYY-MM-DD" }` | `{ "path", "created", "size" }` | `FolderNotSet`, `FolderUnavailable`, `BadPath` |
| `obsidian::create` | `{ "path": string, "content": string }` | `{ "path", "created": true, "size" }` | `FolderNotSet`, `FolderUnavailable`, `BadPath`, `NoteExists` |

A `Note` is `{ "path", "title", "modified", "size" }`: the path relative to the folder with `.md`, the file name without it, the last change as an ISO 8601 time, and the size in bytes. `lines` are the matching lines, `{ "line", "text" }`, each cut to 200 characters.

- **Paths.** Relative to the folder, `.md` optional. `obsidian::read` and `obsidian::backlinks` also take a note's name as in a `[[link]]`, brackets, heading and label included or not. Paths compare as the disk does: in any case and either Unicode form. The writes take the exact path only, so a name that matches two notes never writes to the wrong one.
- **Search.** A note matches when every word of the query is in its path or its text, case-insensitively. Words in the note's path count most; then how often each word occurs.
- **Links.** A name means the note of that exact path if there is one, else the note of that name beside the linking note, else the one with the shortest path: Obsidian's rule. Links inside code, and links to attachments (images, PDFs, canvases), are left out.
- **Left out:** every file or folder whose name starts with a dot (`.obsidian`, `.trash`, `.git`) and every symlink, always; the folders in the `excluded` setting from list, search and the notes scanned for backlinks, while `obsidian::read` and links still reach them. Reading or writing a hidden path, a symlinked note, or a path that leaves the folder through `..` or a symlink is refused with `BadPath`.

`FolderNotSet`: the `folder` setting is empty. `FolderUnavailable` carries the file system's error code (`ENOENT`, `EACCES`); nothing else about the folder.

### Writes

`obsidian::append`, `obsidian::daily::append` and `obsidian::create` change files; the four reads are marked `readOnly`, these three are not, so MCP hosts ask before calling them. Each write is one file operation that cannot overwrite an edit made at the same moment elsewhere:

- `obsidian::append` opens the existing note once for appending (`O_APPEND`, never `O_CREAT`, never through a symlink) and adds the text on a new line. The note's earlier text is never rewritten, and a note renamed a moment before is not brought back.
- `obsidian::create` creates the file only if it does not exist (`O_EXCL`), so it never replaces a note, even one another device created a moment before.
- `obsidian::daily::append` tries to create the day's note and appends when it exists. Obsidian's daily note template is not applied to a note this worker creates.

What the worker cannot do is see a conflict a sync tool makes later: if a phone edits the same note before the folder's sync picks up the worker's append, the sync tool decides what survives (Obsidian Sync merges Markdown; Git and Syncthing may keep a conflict copy).

## Permissions

The four reads may run without approval. The three writes are left out of `iii-permissions.yaml`, so they need approval. `obsidian::on-config-change` re-reads the settings when the configuration worker reports a change; agents may not call it.

## Observability

Each invocation is one wide event in the engine's logs (`engine::logs::list` with the call's trace id) under `obsidian`: the note's path, counts (links, matches, sizes), and for a write `effect: "write"` and which write. A note's text and a search's words are never on it; a search records only the query's length and number of words.

## Limits

Every call reads the folder from disk, and `obsidian::search` and `obsidian::backlinks` read every note. That is quick for thousands of notes and slow for hundreds of thousands; there is no index. Notes are read as UTF-8.
