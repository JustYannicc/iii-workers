---
name: signalbox-drive
description: >-
  Finds files in a person's Google Drive and reads Docs, Sheets, Slides and text files as text. Use it when a person asks for a document, wants to know what a file says, or an automation needs the content of their files.
---

# signalbox-drive

This worker reads Google Drive. Each function acts in one Google account that a person connected by signing in through `signalbox-connect`; the worker itself holds no token. A person can connect several Google accounts and give each a name, such as `personal` and `work`. Every function takes that name as `account`, and uses the default account when it is left out.

It needs `signalbox-connect` running on the same engine and a Google account with Drive turned on.

## When to Use

- A person asks for a document by name or content: `drive::files::list` with `query` such as `name contains 'budget'` or `fullText contains 'invoice'`.
- A person asks what a document says: `drive::files::read` with its id.
- A person names which of their Google accounts: pass it as `account`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries. If the reason says Drive is not turned on, the link turns it on.

## Boundaries

- It only reads. It cannot create, change, share or delete files.
- `drive::files::download` hands over bytes for another function to use; for what a document says, `drive::files::read` is the one. Files over connect's limit (10 MB by default) fail with `AnswerTooLarge`.
- `drive::files::read` reads Google Docs, Sheets (the first sheet, as CSV), Slides and text files, up to 100,000 characters. Images, PDFs and other files fail with `NotText`; give the person the file's `web_link`.
- A search is Drive's own query language, with values in single quotes.
- Lists come in pages: pass `next_page_token` back as `page_token` until it is null.

## Functions

- `drive::files::list` — files, most recently changed first, matching a Drive search.
- `drive::files::get` — what is known about one file: name, type, when it changed, where to open it.
- `drive::files::read` — a Doc, Sheet, Slides or text file as text.
- `drive::files::download` — any file as it is, base64-encoded, such as an image or a PDF to pass on.
