---
name: google-docs
description: >-
  Reads, writes and reviews a person's Google Docs as they would in the editor: the text with the index of every paragraph, find and word count, editing and formatting, tables, headers and footers, smart chips, tabs, comments, and suggesting, accepting and rejecting edits. Use it when a person asks what a document says or wants one written, changed or reviewed.
---

# google-docs

This worker reads and edits Google Docs. Each function acts in one Google account that a person connected by signing in through `connect`; the worker itself holds no token. A person can connect several Google accounts and give each a name, such as `personal` and `work`. Every function takes that name as `account`, and uses the default account when it is left out.

Every edit addresses the document by index: a position in UTF-16 code units, from 1 in the body and from 0 in a header, footer or footnote (`segment_id`). Read the indexes with `google-docs::documents::text` or `google-docs::text::find` first, and remember that an edit moves every index after it: make several edits from the end of the document backwards, or read again in between. To edit only what you read, pass the `revision_id` you read as `required_revision_id`; Google then refuses the edit if anyone changed the document since. Pass `suggest: true` to make a content or formatting edit a suggestion for the document's editors instead.

It needs `connect` running on the same engine and a Google account with Google Docs turned on. To find a document by name, use the Drive worker (`google-drive::files::list`); this worker takes a document id. Creating, copying, renaming, moving, version history and downloading the document call the Drive worker, which must run on the same engine with Drive turned on for the account.

## When to Use

- A person asks what a document says: `google-docs::documents::text`, and pass `next_index` back as `from_index` until it is null.
- A person wants a sentence added, changed or removed: find it with `google-docs::text::find`, then insert, delete or replace at those indexes.
- A person wants a placeholder such as `{{name}}` filled in everywhere: `google-docs::text::replace-all`.
- A person wants a new document written: `google-docs::documents::create`, then `google-docs::text::append`, then styles, lists, tables and headers.
- A person wants to review: read `google-docs::comments::list` and `google-docs::suggestions::list`, reply or resolve with `google-docs::comments::reply`, accept or reject suggestions.
- A person wants changes proposed rather than made: `google-docs::suggestions::create`, with Google's own requests, content and formatting only.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries.
- A person wants a document copied, renamed, moved, put in the bin or downloaded: the file functions, which go through the Drive worker. To share it use `google-drive::permissions::create`, to publish it `google-drive::revisions::update-any`, to have it approved `google-drive::approvals::start`; each asks the person.
- A function fails with `NotOffered`: tell the person this worker cannot do it yet and they can do it in the editor or Drive; its reason says what is missing and its route what will do it.

## Boundaries

- The file functions (create, copy, rename, move, star, trash, details, versions, export) call the Drive worker; without it running they fail with `ServiceUnavailable`. Export gives Markdown, PDF and Word; other formats fail with `NotOffered`.
- Headers, footers and footnotes are read and written with their `segment_id`, from index 0; `google-docs::documents::get` lists their ids.
- An image must be at a public address; Google fetches it once. Images from Drive or Photos are not offered yet.
- A table is named by its `table_start_index` from the `tables` of `google-docs::documents::text`; rows and columns count from 0. Cell text is written with `google-docs::text::insert` at the indexes `documents::text` shows for that cell.
- What reaches others waits for the person's approval of exactly that call: every function that comments, replies, edits or deletes a comment, creates, accepts, rejects or withdraws a suggestion, and `google-docs::person-chips::insert`. Give `document_title` and the thread's words, author and reply authors exactly as `google-docs::comments::list` or `google-docs::suggestions::list` answers them, a text longer than 200 characters by its first 150 to 200. `NotWhatWasApproved` means the document has moved on: read again, then ask again.
- A copy, a move or a shortcut goes only into a folder nobody else has; Drive's refusal names the function that asks the person for the rest.
- A document published to the web shows an edit there by itself, unless whoever published it turned that off.
- An edit gives nobody access and can be taken back by a person in the document's version history, not by a function here. Removing a named range, and removing or changing a dropdown list, answers it in `before`.
- In a comment, write each address in plain letters with a space on both sides: one that could be missed or misread is refused.
- A field a function does not take is refused by name.
- Only the author may edit or delete a comment or reply, or withdraw a suggestion; accepting a suggestion needs edit access.
- `google-docs::documents::get` answers the body's elements, named ranges, header, footer and footnote ids and the page setup, not lists or inline objects.
- Functions that fail with `NotOffered` do nothing; do not retry them.
- Tabs, named ranges, column widths and deleting headers and footers cannot be suggested. No edit takes `suggest: true`: it is refused, never made as an edit.
- While people are asked to approve the file (`google-drive::approvals::list`), an edit takes back the approvals already given, unless the request was started otherwise. Tell the person before editing such a document.
- `blanked: true` on a PDF or Word export: something in it was changed on the way, so it is not byte for byte Google's. Tell the person, and never upload it in place of the original.

## Functions

- `google-docs::documents::text` — the text paragraph by paragraph with indexes, named styles and table cells, and the tables and tabs.
- `google-docs::documents::get` — Google's own JSON of the body, for what the text does not show.
- `google-docs::text::find`, `google-docs::documents::count` — where some text is; words and characters.
- `google-docs::documents::create` — a new blank document with a title, which only the account can open.
- `google-docs::text::insert`, `google-docs::text::append` — text at an index, or at the end of the body, a tab, a header, footer or footnote.
- `google-docs::text::replace-all`, `google-docs::content::delete` — every occurrence replaced; a range removed.
- `google-docs::text::update-style`, `google-docs::paragraphs::update-style`, `google-docs::named-styles::update` — character and paragraph formatting, and what each named style looks like.
- `google-docs::paragraphs::bullets`, `google-docs::paragraphs::remove-bullets` — lists and checklists, on and off.
- `google-docs::documents::update-style`, `google-docs::sections::insert`, `google-docs::sections::update-style`, `google-docs::page-breaks::insert` — page setup, sections and columns, page breaks.
- `google-docs::headers::create`, `google-docs::headers::delete`, `google-docs::footers::create`, `google-docs::footers::delete`, `google-docs::footnotes::create` — headers, footers and footnotes.
- `google-docs::tables::insert`, `google-docs::table-rows::insert`, `google-docs::table-rows::delete`, `google-docs::table-columns::insert`, `google-docs::table-columns::delete` — tables and their rows and columns.
- `google-docs::table-cells::merge`, `google-docs::table-cells::unmerge`, `google-docs::table-cells::update-style`, `google-docs::table-columns::update`, `google-docs::table-rows::update-style`, `google-docs::tables::pin-header-rows` — merging, cell style, widths, heights, repeated header rows.
- `google-docs::images::insert`, `google-docs::images::replace`, `google-docs::positioned-objects::delete` — images by public address.
- `google-docs::person-chips::insert`, `google-docs::date-chips::insert`, `google-docs::link-chips::insert` — smart chips.
- `google-docs::dropdowns::define`, `google-docs::dropdowns::update-definition`, `google-docs::dropdowns::delete-definition`, `google-docs::dropdowns::insert`, `google-docs::dropdowns::select` — dropdown chips and their options.
- `google-docs::named-ranges::create`, `google-docs::named-ranges::delete`, `google-docs::named-ranges::replace` — names on ranges that survive edits.
- `google-docs::tabs::create`, `google-docs::tabs::update`, `google-docs::tabs::delete` — document tabs.
- `google-docs::comments::list`, `google-docs::comments::create`, `google-docs::comments::reply`, `google-docs::comments::update`, `google-docs::comments::delete`, `google-docs::comments::delete-reply` — comments: read, add, reply, resolve, reopen, assign, edit, delete.
- `google-docs::suggestions::list`, `google-docs::suggestions::accept`, `google-docs::suggestions::reject`, `google-docs::suggestions::delete` — suggested edits.
- `google-docs::suggestions::create` — propose edits instead of making them; needs an approval of the whole call, not only its line.
- `google-docs::documents::batch-update` — Google's own batchUpdate requests, several edits applied together, all or none; only kinds that change content or formatting. Name in `fields` only what changes (`*` is every field); one without a value is reset, which `resets` has to say (`["updateTextStyle.bold"]`), here and in `google-docs::suggestions::create`.
- `google-docs::versions::restore`, `google-docs::versions::name`, `google-docs::documents::set-language`, `google-docs::tables-of-contents::insert`, `google-docs::page-numbers::insert`, `google-docs::bookmarks::create`, `google-docs::equations::insert`, `google-docs::drawings::insert`, `google-docs::charts::insert`, `google-docs::horizontal-lines::insert`, `google-docs::column-breaks::insert`, `google-docs::watermarks::set`, `google-docs::building-blocks::insert`, `google-docs::images::insert-from-drive`, `google-docs::images::edit`, `google-docs::checklists::check`, `google-docs::lists::restart-numbering`, `google-docs::tables::sort`, `google-docs::tabs::duplicate`, `google-docs::reactions::add`, `google-docs::spelling::check`, `google-docs::documents::compare`, `google-docs::documents::translate`, `google-docs::citations::insert`, `google-docs::preferences::update` — what no Google API offers yet: each fails with `NotOffered`, naming the browser route planned for it.
- `google-docs::documents::copy`, `google-docs::documents::rename`, `google-docs::documents::move`, `google-docs::documents::star`, `google-docs::documents::trash`, `google-docs::documents::details`, `google-docs::versions::list`, `google-docs::documents::export` — the document as a file, through the Drive worker.
- `google-docs::documents::share`, `google-docs::documents::publish`, `google-docs::approvals::request` — refuse with `NotOffered`, naming the Drive function that asks the person.
- `google-docs::documents::activity`, `google-docs::documents::email`, `google-docs::extensions::run` — who viewed it, emailing it, its Apps Script: they fail with `NotOffered`, naming the worker each will call.
- `google-docs::on-config-change` — re-reads the worker's settings when the configuration worker reports a change; the configuration worker's event runs it, nothing else should.

Every edit answers the document's new `revision_id`; `google-docs::suggestions::create` also the `suggestion_ids` it made.
