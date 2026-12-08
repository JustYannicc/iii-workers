---
name: drive
description: >-
  Finds files in a person's Google Drive, across all their Google accounts at once, and reads Docs (as Markdown), Sheets, Slides and text files as text. Use it when a person asks for a document, wants to know what a file says, pastes a Docs or Drive link, or an automation needs the content of their files.
---

# drive

This worker reads Google Drive, My Drive and shared drives alike. Each function acts in a Google account that a person connected by signing in through `signalbox-connect`; the worker itself holds no token. A person can connect several Google accounts and give each a name, such as `personal` and `work`. `drive::files::search` looks in all of them unless one is named; the other functions take the name as `account` and use the default account when it is left out.

It needs `signalbox-connect` running on the same engine and a Google account with Drive turned on.

## When to Use

- A person asks for a document and does not say where: `drive::files::search` with plain words as `text`, such as `budget 2026`. Each result says which account it is in; pass that `account` on when reading it.
- A search needs dates, owners or folders: `drive::files::search` or `drive::files::list` with Drive's own language as `query`, such as `modifiedTime > '2026-11-01T00:00:00'`.
- A person asks what a document says, or pastes a link from Docs, Sheets, Slides or Drive: `drive::files::read` with the id or the link.
- A long document: `drive::files::read` returns as many characters as the worker's `maxChars` setting allows (100,000 unless changed), or `max_chars`, and says `truncated` when it cut.
- A function fails with `AccountNotFound` or `SignInRequired`, or a search lists an account in `missed` with a `sign_in_url`: give the person that link. If the reason says Drive is not turned on, the link turns it on.

## Boundaries

- It only reads. It cannot create, change, share, move or delete files, or read comments, permissions or revisions.
- `drive::files::read` reads Google Docs as Markdown, Sheets as CSV of the first sheet only, Slides as plain text, and text files as they are. PDFs, images, Office files and other binary files fail with `NotText`, because connect cannot pass bytes on yet; give the person the file's `web_link`. A folder, form or site fails with `NotText` too: list a folder's files with `query` `'<id>' in parents`. For a public web page, use `reader::read`.
- Words found by content come back in Drive's order of relevance per account, then the newest of them; a file that matches but ranks low in a large Drive can be missing. Narrow the words or add a `type` rather than raising `limit`.
- `drive::files::search` answers one merged list, without further pages; `drive::files::list` pages through one account with `next_page_token`. When `incomplete` is true, Drive skipped some shared drives: narrow the search.
- Trashed files are left out of a search, not of a list.

## Functions

- `drive::files::search` — files matching words or a Drive search in every connected account, newest first, each with its account.
- `drive::files::list` — one account's files a page at a time, most recently changed first (by relevance for a fullText search).
- `drive::files::get` — what is known about one file: name, type, when it changed, where to open it.
- `drive::files::read` — a Doc, Sheet, Slides or text file as text, by id or link; a shortcut is read as its file.
