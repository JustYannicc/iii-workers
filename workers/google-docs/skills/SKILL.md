---
name: google-docs
description: >-
  Reads, creates and edits a person's Google Docs: the text with the index of every paragraph, Google's own document JSON, and edits such as inserting, replacing, styling, lists, tables, images and named ranges. Use it when a person asks what a document says or wants one written or changed.
---

# google-docs

This worker reads and edits Google Docs. Each function acts in one Google account that a person connected by signing in through `signalbox-connect`; the worker itself holds no token. A person can connect several Google accounts and give each a name, such as `personal` and `work`. Every function takes that name as `account`, and uses the default account when it is left out.

Every edit addresses the document by index: a position in UTF-16 code units from the start of the body, which starts at 1. Read the indexes with `google-docs::documents::text` first, and remember that an edit moves every index after it: make several edits from the end of the document backwards, or read again in between. To edit only what you read, pass the `revision_id` you read as `required_revision_id`; Google then refuses the edit if anyone changed the document since.

It needs `signalbox-connect` running on the same engine and a Google account with Google Docs turned on. To find a document by name, use the Drive worker's `google-drive::files::list`; this worker takes a document id.

## When to Use

- A person asks what a document says: `google-docs::documents::text`, and pass `next_index` back as `from_index` until it is null.
- A person wants a sentence added, changed or removed: find its paragraph's indexes with `google-docs::documents::text`, then insert, delete or replace.
- A person wants a placeholder such as `{{name}}` filled in everywhere: `google-docs::text::replace-all`.
- A person wants a new document written: `google-docs::documents::create`, then `google-docs::text::append`, then styles, lists and tables.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries.

## Boundaries

- It cannot find documents by name or list them, share them, move them or delete them; that is Drive.
- It cannot read comments or accept suggestions. `google-docs::documents::get` can show the text as if suggestions were accepted or rejected.
- Headers, footers, footnotes, table rows and columns and deleting bullets have no function of their own: use `google-docs::documents::batch-update` with Google's requests.
- An image must be at a public address; Google fetches it once.
- `google-docs::documents::get` answers the body's elements, named ranges, header, footer and footnote ids and the document style, not lists or inline objects.

## Functions

- `google-docs::documents::text` — the text paragraph by paragraph, each with its start and end index, and the document's tabs.
- `google-docs::documents::get` — Google's own JSON of the body, with every index and style, for what the text does not show.
- `google-docs::documents::create` — a new blank document with a title.
- `google-docs::text::insert`, `google-docs::text::append` — text at an index, or at the end of the body or a tab.
- `google-docs::text::replace-all` — every occurrence of some text, or of a regular expression, replaced.
- `google-docs::content::delete` — everything between two indexes removed.
- `google-docs::text::update-style` — bold, italic, size, colour, font or a link on a range.
- `google-docs::paragraphs::update-style` — headings, alignment, spacing and indents of the paragraphs in a range.
- `google-docs::paragraphs::bullets` — the paragraphs in a range made a bulleted or numbered list.
- `google-docs::tables::insert`, `google-docs::images::insert`, `google-docs::page-breaks::insert` — an empty table, an image from a public address, or a page break.
- `google-docs::named-ranges::create`, `google-docs::named-ranges::delete`, `google-docs::named-ranges::replace` — a name on a range that survives edits, removing it, and replacing the text it covers.
- `google-docs::documents::batch-update` — Google's own batchUpdate requests, applied together, for anything else.
- `google-docs::on-config-change` — re-reads the worker's settings when the configuration worker reports a change; the configuration worker's event runs it, nothing else should.

Every edit answers the document's new `revision_id`.
