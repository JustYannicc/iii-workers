# google-docs

A person's Google Docs as functions on the engine: read a document's text with the index of every paragraph, read Google's own document JSON, create documents and edit them, for any Google account connected through [`signalbox-connect`](../connect).

Google Docs is a service of the Google suite. One Google sign-in serves [Gmail](../gmail), [Google Drive](../google-drive), Docs and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token.

## Docs and iii's `document` worker

iii's stock `document` worker turns Office files into Markdown and edits nothing, so editing a Google Doc has no stock layer: it is all here. Reading a Google Doc as plain text also goes through Drive's export (`google-drive::files::read`); an Office file kept in Drive goes to `document::to-markdown` once connect can carry bytes.

## Connect an account

Google lets no app register itself, so whoever runs the engine sets up one Google OAuth app once (connect's README, "An OAuth app for a suite") and enables the **Google Docs API** in its Google Cloud project. After that, a person opens `<public_url>/connect`, ticks Google Docs under **Google**, presses **Connect Google** and agrees at Google.

```sh
pnpm call connect::accounts::sign-in '{"service":"google-docs","account":"work"}'   # the link to open
```

It asks Google for one scope beside who signed in: `https://www.googleapis.com/auth/documents`, to read, create and edit every document the person can. `documents.get`, `documents.create` and `documents.batchUpdate` each accept it alone. Images are fetched by Google from a public address, so no Drive scope is needed. `drive.file` would limit the worker to documents it created or a person opened with it, which rules out editing a document a person names.

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it, and `document_id`, as in the document's address `docs.google.com/document/d/<id>/edit` (except `google-docs::documents::create`). An index is Google's: a position in UTF-16 code units from the start of the body, which starts at 1. `tab_id` picks a tab of a document with several; the first tab without it.

| Function | Does | Google request |
| --- | --- | --- |
| `google-docs::documents::text` | The text paragraph by paragraph, each with its start and end index and named style, tables included, and the document's tabs | `documents.get` |
| `google-docs::documents::get` | The body's structural elements as Google gives them, named ranges, header, footer and footnote ids, the document style and tabs | `documents.get` |
| `google-docs::documents::create` | A blank document with a title, and where to open it | `documents.create` |
| `google-docs::text::insert` | Text at an index | `insertText` |
| `google-docs::text::append` | Text at the end of the body, or of a tab | `insertText` at `endOfSegmentLocation` |
| `google-docs::text::replace-all` | Every occurrence of some text (or a regular expression) replaced; answers how many | `replaceAllText` |
| `google-docs::content::delete` | Everything between two indexes removed | `deleteContentRange` |
| `google-docs::text::update-style` | A text style on a range | `updateTextStyle` |
| `google-docs::paragraphs::update-style` | A paragraph style on the paragraphs in a range | `updateParagraphStyle` |
| `google-docs::paragraphs::bullets` | The paragraphs in a range made a list | `createParagraphBullets` |
| `google-docs::tables::insert` | An empty table at an index or the end | `insertTable` |
| `google-docs::images::insert` | An image from a public address at an index or the end; answers its object id | `insertInlineImage` |
| `google-docs::page-breaks::insert` | A page break at an index or the end | `insertPageBreak` |
| `google-docs::named-ranges::create` | A name on a range; answers its id | `createNamedRange` |
| `google-docs::named-ranges::delete` | Named ranges removed by name or id; the text stays | `deleteNamedRange` |
| `google-docs::named-ranges::replace` | The text of named ranges replaced, by name or id | `replaceNamedRangeContent` |
| `google-docs::documents::batch-update` | Google's own requests, applied together, all or none; answers every reply | `documents.batchUpdate` |

Every edit is one `documents.batchUpdate` and answers `revision_id`, the document's revision after it. Every edit but `google-docs::documents::create` takes `required_revision_id`: Google refuses the edit with 400 if the document is no longer at that revision, so a caller edits only what it read. The text and JSON readers answer the `revision_id` they read.

Styles are Google's own objects, such as `{"bold":true}` or `{"namedStyleType":"HEADING_1"}`; `fields` names which of them to set, and is the style's own keys when left out.

```sh
pnpm --filter signalbox-connect dev
pnpm --filter google-docs dev
pnpm call google-docs::documents::create '{"title":"Plans"}'
pnpm call google-docs::text::append '{"document_id":"<id>","text":"Water the plants.\n"}'
pnpm call google-docs::documents::text '{"document_id":"<id>"}'
```

## Long documents

`google-docs::documents::text` and `google-docs::documents::get` answer at most a setting's worth and say where to go on: `next_index` is null at the end of the body, and otherwise goes back in as `from_index`. A paragraph the limit cuts is given in two parts that meet. An element of `google-docs::documents::get` that is larger than an answer may be on its own, such as a long table, is replaced by `{ startIndex, endIndex, omitted }`; read its text with `google-docs::documents::text`. The tab's style, named ranges and header, footer and footnote ids come with the first part only; the two lists get at most a quarter of an answer each, and `lists_cut` says when they were cut.

| Setting | Default | For |
| --- | --- | --- |
| `getMaxChars` | 100000 | Characters of Google's JSON one `google-docs::documents::get` answer carries |
| `textMaxChars` | 100000 | Characters of text one `google-docs::documents::text` answer carries |

Change them with `configuration::set` on the entry `google-docs` while the worker runs.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Google Docs is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Google answered with an error: 404 for a document the account cannot see, 400 for an index outside the document, a part of a table, or a `required_revision_id` that is no longer current | Read its `reason`; read the document again before another edit |
| `UnexpectedAnswer` | Google answered with something this worker cannot read | For an edit, read the document before sending it again: it may have happened |
| `TabNotFound` | The document has no tab with that `tab_id` | Pick one of the `tabs` it lists |

## Permissions

`google-docs::documents::get` and `google-docs::documents::text` change nothing, but they read a person's documents, so none is open to agents without approval until a rule decides what an agent may read unattended. Every other function creates or changes a document in the person's name and needs approval.

## Wide events

Each call's event carries the document's id, the tab, counts (paragraphs or elements returned, occurrences replaced) and the kinds of requests sent, never a title or any text.

## What is not here

- Finding, listing, sharing or deleting documents: that is Drive's API, under another address; see the [Drive worker](../google-drive).
- Comments, and accepting or rejecting suggestions: Google Docs' API offers neither; the Drive API has comments.
- Functions of their own for headers, footers, footnotes, table rows and columns, merged cells and removing bullets: `google-docs::documents::batch-update` takes Google's requests for them.
- Lists and inline objects in `google-docs::documents::get`, and headers' and footers' content: left out to keep the answer bounded.
- Uploading an image: the Google Docs API takes an image only by a public address that Google fetches once; it has no upload, so bytes through connect would not change this.
- "Across every account": a document lives in one account, so every function acts in one.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Google Docs in the Google suite: its address and scope |
| `src/contracts.ts`, `src/edits.ts`, `src/fields.ts` | The functions' contracts and the fields they share |
| `src/document.ts` | Google's document, and how it becomes text and parts |
| `src/read.ts`, `src/write.ts` | The handlers |
| `src/batch.ts` | One batchUpdate per edit, and the pieces of a request |
| `src/settings.ts` | How much one answer carries |
| `tests/` | The handlers against a stand-in for connect |
| `live/fake.ts` | Google Docs in memory, for a proof on a local engine without Google |
