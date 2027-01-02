# google-docs

A person's Google Docs as functions on the engine: everything a person does in the Docs editor that Google's API offers (reading with indexes, finding, counting, writing, formatting, tables, headers and footers, smart chips, tabs, comments and suggestions), and a function that says so for what it does not yet, for any Google account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

## Install

```sh
iii call compose::add worker=google-docs worker=connect worker=google-drive
```

`connect` holds the Google sign-in. `google-drive` is needed by the functions that treat the document as a file (create, copy, rename, move, star, trash, details, versions, export); the other document functions use Google Docs directly.

## Quickstart

With a Google account connected (see Configuration):

```sh
iii call google-docs::documents::create title=Plans
# { "document_id": "1AbC…", "revision_id": "…", "title": "Plans", "web_link": "https://docs.google.com/document/d/1AbC…/edit" }

iii call google-docs::text::append document_id=1AbC… text="Water the plants."
# { "document_id": "1AbC…", "revision_id": "…", "suggestion_ids": [] }

iii call google-docs::documents::text document_id=1AbC…
# { "document_id": "1AbC…", "end_index": 19, "next_index": null, "tab_id": "t.0", "tables": [], "tabs": [ … ],
#   "paragraphs": [ { "start_index": 1, "end_index": 19, "style": "NORMAL_TEXT", "cell": null, "text": "Water the plants.\n" } ], … }
```

## Configuration

Entry `default-google-docs` in the default Compose namespace (`google-docs` when started directly), changed while the worker runs (`pnpm call configuration::set '{"id":"default-google-docs","value":{…}}'`).

| Setting | Default | For |
| --- | --- | --- |
| `getMaxChars` | 100000 | Characters of Google's JSON one `google-docs::documents::get` answer carries, and of threads one `google-docs::comments::list` or `google-docs::suggestions::list` answer does |
| `textMaxChars` | 100000 | Characters of text one `google-docs::documents::text` answer, the matches of `google-docs::text::find` or a Markdown `google-docs::documents::export` carries. An export goes on from `next_char`, and is also held to `google-drive`'s own `maxChars` |

### Connect an account

Google Docs is a service of the Google suite. One Google sign-in serves [Gmail](https://github.com/JustYannicc/iii-workers/tree/main/workers/gmail), [Google Drive](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-drive), Docs and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token.

Google lets no app register itself, so whoever runs the engine sets up one Google OAuth app once ([connect's README, "Setting up a suite that needs an OAuth app"](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#setting-up-a-suite-that-needs-an-oauth-app)) and enables the **Google Docs API** and the **Google Drive API** (which makes a new document) in its Google Cloud project. Open **Connections** in iii's console. If the account is new, choose **Connect Google** and sign in. The list that opens has the services to ask for ticked. If Google Docs is off for an account, choose **Choose services** in the account's menu, tick it and approve access at Google.

```sh
pnpm call connect::accounts::sign-in '{"service":"google-docs","account":"work"}'   # the link to open
```

For the Docs API it asks Google for one scope beside who signed in: `https://www.googleapis.com/auth/documents`, to read, create and edit every document the person can. `documents.get` and `documents.batchUpdate` each accept it alone. A new document is made by Drive, since `documents.create` cannot skip an organisation's [default of opening new files to everyone in it](https://knowledge.workspace.google.com/admin/drive/set-general-access-sharing-options-for-your-organization), so `google-docs::documents::create` needs Google Drive turned on for the account too. Images are fetched by Google from a public address, so no Drive scope is needed. `drive.file` would limit the worker to documents it created or a person opened with it, which rules out editing a document a person names.

## Google's own tools

Details, version history and exports pass Drive's questions back as `QuestionOpen`, keep unknown publication status as null and label a plain-text `md` result with `text/plain` and `left_out`. On these accounts, creating, copying, renaming, moving, starring or trashing a document stops before a Drive request.

When the account uses Google's tools, `google-docs::documents::get`, `google-docs::documents::text`, `google-docs::documents::count`, `google-docs::text::find`, `google-docs::comments::list` and `google-docs::suggestions::list` each call [`read_doc`](https://developers.google.com/workspace/docs/api/reference/mcp/tools_list/read_doc) once per part. Enable the [Docs MCP API](https://developers.google.com/workspace/docs/api/guides/configure-mcp-server) for that sign-in. Other accounts use `documents.get`. A refusal or a missing answer ends the read. The worker never tries the API after a tool call.

The inputs, answer fields and paging are the same. Google gets the document id and any `suggestions_view_mode`. Both thread lists ask for comments with suggestions inline. The worker picks tabs and segments, finds and counts words, filters threads and cuts parts locally. Reads made as part of an edit still use the API.

Google describes `content` as a JSON object without listing its fields. The worker accepts that object or its JSON text. It needs the requested `documentId`, the `title`, and `tabs` with their ids, titles and body contents. Without them, or if the requested `comments` or `suggestions` list is missing, the read fails with `UnexpectedAnswer`. An explicit empty list is empty. When Google leaves out `revisionId`, `revision_id` is null. The same applies to `documentStyle` and `document_style`. Missing collections of named ranges, headers, footers and footnotes give empty `named_ranges`, `header_ids`, `footer_ids` and `footnote_ids`, as on the API. Google’s published schema lists no way to tell whether it left out other parts of the document.

## Docs and iii's stock workers

No stock iii worker is a layer for this. Checked: `document` and `pdf` read Office files and PDFs as Markdown and edit nothing; `storage` keeps bytes by key; `openwiki` is a wiki over git repositories; `canvas` keeps diagrams; `browser` and `web` drive pages and send HTTP requests, which makes them routes, not places a document lives. So everything a person does inside a Google Doc is here. What a person does with it as a file (copying, renaming, moving, sharing, version history, publishing, approvals, downloading) is Drive's API: the functions for it here call the [Drive worker](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-drive)'s, which must run on the same engine with Drive turned on for the account.

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it, and `document_id`, as in the document's address `docs.google.com/document/d/<id>/edit` (except `google-docs::documents::create`). An index is Google's: a position in UTF-16 code units, from 1 in the body and from 0 in a header, footer or footnote. `tab_id` picks a tab of a document with several, the first without it; `segment_id` picks a header, footer or footnote, the body without it. A table is named by `table_start_index`, from the `tables` of `google-docs::documents::text` (with `segment_id` for a table in a header, footer or footnote), with rows and columns from 0.

Reading:

| Function | Does |
| --- | --- |
| `google-docs::documents::text` | The text paragraph by paragraph with start and end indexes, named style and the table cell each is in, and the tables and the document's tabs; the body, or a header, footer or footnote with `segment_id` |
| `google-docs::documents::get` | Google's own structural elements, named ranges, header, footer and footnote ids and page setup |
| `google-docs::text::find` | Where some text or a regular expression is, as Edit > Find shows; at most 1000 matches and `textMaxChars` of matched text, and a pattern that runs over half a second is stopped |
| `google-docs::documents::count` | Words, characters and paragraphs, as Tools > Word count shows |
| `google-docs::comments::list`, `google-docs::suggestions::list` | The comment threads with their ranges, and the suggested edits, as the comments panel shows them, oldest first, in pages (`after`, `next`); a thread too large for one answer comes alone with `replies_cut` |

Writing and formatting:

| Function | Does |
| --- | --- |
| `google-docs::documents::create` | A blank document with a title, and where to open it; made through `google-drive::files::create` |
| `google-docs::text::insert`, `google-docs::text::append` | Text at an index, or at the end of the body, a tab, a header, a footer or a footnote |
| `google-docs::text::replace-all` | Every occurrence of some text (or a regular expression) replaced; answers how many |
| `google-docs::content::delete` | Everything between two indexes removed |
| `google-docs::text::update-style` | Bold, italic, size, colour, font, highlight or a link on a range |
| `google-docs::paragraphs::update-style` | Headings, alignment, spacing and indents of the paragraphs in a range |
| `google-docs::paragraphs::bullets`, `google-docs::paragraphs::remove-bullets` | Paragraphs made a bulleted, numbered or checklist list, or taken out of one |
| `google-docs::named-styles::update` | What Normal text, Title or Heading 1–6 look like across the document |
| `google-docs::documents::update-style` | Page setup: size, margins, background, own first-page and even-page headers |
| `google-docs::sections::insert`, `google-docs::sections::update-style` | A section break, and a section's columns and margins |
| `google-docs::page-breaks::insert` | A page break |
| `google-docs::headers::create`, `google-docs::headers::delete`, `google-docs::footers::create`, `google-docs::footers::delete`, `google-docs::footnotes::create` | Headers, footers and footnotes; their text goes in with `segment_id` |
| `google-docs::tables::insert`, `google-docs::table-rows::insert`, `google-docs::table-rows::delete`, `google-docs::table-columns::insert`, `google-docs::table-columns::delete` | A table, and its rows and columns |
| `google-docs::table-cells::merge`, `google-docs::table-cells::unmerge`, `google-docs::table-cells::update-style`, `google-docs::table-columns::update`, `google-docs::table-rows::update-style`, `google-docs::tables::pin-header-rows` | Merged cells, cell colours, borders and padding, column widths, row heights, repeated header rows |
| `google-docs::images::insert`, `google-docs::images::replace`, `google-docs::positioned-objects::delete` | An image from a public address, swapped for another, or a positioned one removed |
| `google-docs::person-chips::insert`, `google-docs::date-chips::insert`, `google-docs::link-chips::insert` | Smart chips for a person, a date, or a file or page |
| `google-docs::dropdowns::define`, `google-docs::dropdowns::update-definition`, `google-docs::dropdowns::delete-definition`, `google-docs::dropdowns::insert`, `google-docs::dropdowns::select` | Dropdown chips: their list of options, placing one, picking an option |
| `google-docs::named-ranges::create`, `google-docs::named-ranges::delete`, `google-docs::named-ranges::replace` | A name on a range that survives edits, removing it, and replacing the text it covers |
| `google-docs::tabs::create`, `google-docs::tabs::update`, `google-docs::tabs::delete` | Tabs: added, renamed, given an icon, moved or nested, deleted |
| `google-docs::documents::batch-update` | Several edits at once, as Google's own requests, all or none, of the kinds that change content or formatting; answers every reply. A field its `fields` names without a value goes back to the default, which the call says in `resets`; `*` names every field |

Comments and suggestions:

| Function | Does |
| --- | --- |
| `google-docs::comments::create` | A comment on a range, optionally assigned to someone |
| `google-docs::comments::reply` | A reply to a comment or a suggestion; with `action` it resolves or reopens the comment |
| `google-docs::comments::update`, `google-docs::comments::delete`, `google-docs::comments::delete-reply` | Editing the account's own post, deleting a comment or a reply |
| `google-docs::suggestions::create` | Proposing edits for the document's editors to accept or reject, once the person approves; what they reset is said in `resets` |
| `google-docs::suggestions::accept`, `google-docs::suggestions::reject`, `google-docs::suggestions::delete` | Accepting or rejecting a suggested edit, or withdrawing the account's own |

Each function above that changes a comment or a suggestion, and `google-docs::person-chips::insert`, reaches someone or takes something away for good, so it runs only on the person's approval of exactly that call ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)). Such a call names what an id does not tell them: the document's title, who began the thread and with which words, the text a comment goes on, whose replies go with a deletion. The worker reads those again once the person approved and changes nothing when the document has it otherwise (`NotWhatWasApproved`); the change goes out at the revision it read. A reply that arrives between that look and the deletion of its comment goes with it unseen where Google does not count it as a new revision, which it does not say. A call that names more people than the 256 characters a person is shown can hold is refused, and so is a comment in which an address could be missed, such as two written without a space between them.

`google-docs::suggestions::create` proposes edits instead of making them, as in Suggesting mode, and answers the `suggestion_ids` it made. What it resets it says in `resets`, as a batch does, and the line the person approves names it. It takes Google's requests, but only the kinds that change content or formatting: no comment, assignee or person's chip. Google refuses suggestions for tabs, named ranges, column widths and deleting headers and footers. Google may [email the document's owner](https://support.google.com/docs/answer/6033474) about a suggestion, so the edits themselves refuse `suggest: true`. The line names every edit that fits; of more it says how many there are, deletions first. So every call of it runs only once the person was shown the whole call, as on [Inbox's decision page](https://github.com/JustYannicc/iii-workers/tree/main/workers/inbox#deciding-a-held-call), on an engine that gives this worker the gate's [receipt key](https://github.com/JustYannicc/iii-workers/blob/main/packages/person-approval/README.md); any other approval is refused as `not_shown_in_full`.

Edits to comments and suggestions go through the Docs API itself: `documents.batchUpdate` has `insertComment`, `addCommentReply`, `updateCommentPost`, `deleteComment`, `deleteCommentReply`, `acceptSuggestion`, `rejectSuggestion` and `deleteSuggestion`, and `documents.get` answers the threads with `commentsViewMode` ([request reference](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request), [comments and suggestions](https://developers.google.com/workspace/docs/api/how-tos/suggestions)). These edits need no Drive scope and no other worker. Google may apply an edit and still fail to save its comment or suggestion threads; such an answer is `UnexpectedAnswer`, and the document should be read before trying again.

Not offered yet: each of these is a function under the name it will keep, with the input and output it will have, that fails with `NotOffered` saying why and naming the route planned for it, so the gap shows to every caller and a caller's code does not change when the route is built.

No Google API offers these; the route is iii's stock `browser` worker driving the Docs editor, which needs a person to sign the account in to Google once in the browser worker's profile. Nobody has, so none is built.

| Function | What a person does |
| --- | --- |
| `google-docs::versions::restore`, `google-docs::versions::name` | File > Version history: restore or name a version |
| `google-docs::documents::set-language` | File > Language |
| `google-docs::tables-of-contents::insert`, `google-docs::page-numbers::insert`, `google-docs::bookmarks::create` | Insert > Table of contents, Page numbers, Bookmark |
| `google-docs::equations::insert`, `google-docs::drawings::insert`, `google-docs::charts::insert`, `google-docs::horizontal-lines::insert`, `google-docs::column-breaks::insert`, `google-docs::watermarks::set`, `google-docs::building-blocks::insert` | Insert > Equation, Drawing, Chart, Horizontal line, Column break, Watermark, Building blocks and the other chips |
| `google-docs::images::insert-from-drive`, `google-docs::images::edit` | An image from Drive or Photos; alt text, crop, size, colour and wrapping |
| `google-docs::checklists::check`, `google-docs::lists::restart-numbering`, `google-docs::tables::sort`, `google-docs::tabs::duplicate` | Ticking a checklist item, restarting a list's numbers, sorting a table, duplicating a tab |
| `google-docs::reactions::add` | Emoji reactions |
| `google-docs::spelling::check`, `google-docs::documents::compare`, `google-docs::documents::translate`, `google-docs::citations::insert`, `google-docs::preferences::update` | Tools > Spelling and grammar, Compare documents, Translate document, Citations, Preferences |

The document as a file. Google's Drive API does these, not the Docs API; each calls the [Drive worker](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-drive)'s function named, so that worker must run on the same engine with Drive turned on for the account. Each first asks Drive what the file is and refuses anything that is not a Google Doc, such as a folder or an uploaded PDF:

| Function | What a person does | Calls |
| --- | --- | --- |
| `google-docs::documents::copy` | Make a copy; a new document from a template | `google-drive::files::copy` |
| `google-docs::documents::rename`, `google-docs::documents::star`, `google-docs::documents::trash` | Rename; star; move to trash or restore | `google-drive::files::update` |
| `google-docs::documents::move` | Move the account's own document between folders nobody else has, answering where it was; add a shortcut in one | `google-drive::files::get`, then `google-drive::files::update` or `google-drive::files::create` |
| `google-docs::documents::details` | File > Details | `google-drive::files::get` |
| `google-docs::versions::list` | See version history | `google-drive::revisions::list` |
| `google-docs::documents::export` | Download as Markdown, PDF or Word; print (PDF) | `google-drive::files::read`, `google-drive::files::download`; .txt, .html, .odt, .rtf and .epub fail with `NotOffered` until the Drive worker exports them |

Left to Drive's own function, so that the person is asked in one place. These refuse with `NotOffered`, naming it:

| Function | What a person does | Use |
| --- | --- | --- |
| `google-docs::documents::share` | Share, general access, transfer ownership | `google-drive::permissions::create` |
| `google-docs::documents::publish` | Publish to the web; stop publishing | `google-drive::revisions::update-any`, on the latest version, or on each published one to stop |
| `google-docs::approvals::request` | File > Approvals | `google-drive::approvals::start` |

Not offered yet, and needing another worker than Drive's:

| Function | What a person does | Route |
| --- | --- | --- |
| `google-docs::documents::activity` | Activity dashboard | The Drive Activity API, which `google-drive::activity::list` does not offer yet either |
| `google-docs::documents::email` | Email collaborators; email as attachment | The gmail worker's drafts, with the link or the Drive worker's export |
| `google-docs::extensions::run` | Run an Apps Script function bound to the document | Apps Script `scripts.run`, in a worker of its own |

An export says `blanked: true` when something in it was changed on the way, so it is not byte for byte what Google sent.

## Long documents

`google-docs::documents::text` and `google-docs::documents::get` answer at most a setting's worth (`getMaxChars`, `textMaxChars`; see Configuration), and never more than 80 KB of JSON whatever the setting, since many callers drop a larger answer whole. They say where to go on: `next_index` is null at the end of the body, and otherwise goes back in as `from_index`. A paragraph the limit cuts is given in two parts that meet. An element of `google-docs::documents::get` that is larger than an answer may be on its own, such as a long table, is replaced by `{ startIndex, endIndex, omitted }`; read its text with `google-docs::documents::text`. The tab's style, named ranges and header, footer and footnote ids come with the first part only; the two lists get at most a quarter of an answer each, and `lists_cut` says when they were cut.

Where somebody suggested edits nobody decided on yet, the new and the old text are both in what `google-docs::documents::text`, `google-docs::documents::get`, `google-docs::documents::count` and `google-docs::text::find` answer, and `suggestions` says so. The first two read one version alone with `suggestions_view_mode`, given again for every part; an edit goes by the indexes of an answer without it.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Google Docs is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Google answered with an error: 404 for a document the account cannot see, 400 for an index outside the document, a part of a table, or a `required_revision_id` that is no longer current | Read its `reason`; read the document again before another edit |
| `QuestionOpen` | Google has a question for the person | Answer it and repeat the same call |
| `ToolRefused` | The person or administrator declined, a limit was reached or the tool cannot run | Read `by` and, for a limit, `renews_at` when given |
| `ToolNotListed` | Connect does not list the tool | Check the Docs connection |
| `UnexpectedAnswer` | Google answered with something this worker cannot read, or the fields needed on every part cannot fit | For an edit, read the document before sending it again: it may have happened |
| `TabNotFound` | The document has no tab with that `tab_id` | Pick one of the `tabs` it lists |
| `NeedsPersonApproval` | The function reaches others and the person has not approved exactly this call | Ask the person; its `reason` says which case it is |
| `NotWhatWasApproved` | The document, thread or text is not what the approved call says; nothing was changed | Read it again and ask with what it says now |
| `NotOffered` | This worker cannot do it yet | Read its `reason` and `planned_route`; a person does it in the editor or Drive meanwhile |
| `ServiceUnavailable` from `google-docs::documents::create` or a file function | The google-drive worker is not running on the engine, or did not answer a read in time | Start it, with Drive turned on for the account |
| `UnexpectedAnswer` from `google-docs::documents::create` or a file function | The google-drive worker stopped or did not answer in the middle of a change | Look in Drive before sending it again: the document may exist, or the change may have happened |
| `SegmentNotFound` | The tab has no header, footer or footnote with that `segment_id` | Take one from `google-docs::documents::get` |
| `PatternTooSlow` | A regular expression ran over half a second and was stopped | Write it without nested repetition |

## Permissions

`google-docs::documents::get`, `google-docs::documents::text`, `google-docs::text::find`, `google-docs::documents::count`, `google-docs::comments::list` and `google-docs::suggestions::list` change nothing, but they read a person's documents and what people wrote about them, so none is open to agents without approval until a rule decides what an agent may read unattended.

The worker holds every function that comments, answers or decides on a suggestion, or mentions a person, to the person's approval of that call. Google may email whoever a comment names by address, and shows neither comments nor suggestions to those who may only view the document, so accepting a suggestion shows them the change for the first time; the lines say so. A reply that hands a comment to somebody else carries who has it now (`assigned_now`), and changes nothing when that is another person. The other edits run without asking (a document [published to the web](https://support.google.com/docs/answer/183965) shows them there by itself, unless whoever published it turned that off): they give nobody access, Google emails only [those who asked for it for that document](https://support.google.com/docs/answer/91588), and a person can bring back an [earlier version](https://support.google.com/docs/answer/190843). No Google API can, and Google does not say whether that brings back comments and suggestions on what was removed, nor that it keeps named ranges and dropdown lists: `google-docs::named-ranges::delete`, `google-docs::dropdowns::delete-definition` and `google-docs::dropdowns::update-definition` answer what they removed or replaced in `before`. No edit looks whose document it is: one that anyone with the link may edit can be somebody else's, who then reads what is written there. `google-docs::documents::batch-update` takes only the kinds of request those edits send, with the fields Google documents for them, at any depth.

The file functions run what `google-drive` lets run: a copy, a move or a shortcut only into a folder nobody else has, and the bin only while nobody else has the document, it is not published to the web, and the account may take it out again. For the rest they answer Drive's refusal, which names the function that asks the person. A document [published to the web](https://support.google.com/docs/answer/183965) shows an edit there by itself, unless whoever published it turned that off. `google-docs::extensions::run` and `google-docs::on-config-change` are denied to agents.

## Wide events

Each call's event carries the document's id, the tab, counts (paragraphs, elements, matches, words, comments returned, occurrences replaced), the kinds of requests sent and whether they were suggestions, and for a file function the Drive function it called (`drive.function`); never a title, any text, a comment or who wrote it.

## What is not here

- What no Google API offers, or what another Google API offers: the functions above that fail with `NotOffered`, with their routes.
- View settings of a person's own editor (zoom, ruler, full screen, non-printing characters, dark theme), working offline, voice typing, Explore and the Gemini panel, accessibility and notification settings, and undo: they live in one person's editor, not in the document.
- Lists and inline objects in `google-docs::documents::get`: left out to keep the answer bounded.
- Uploading an image: the Google Docs API takes an image only by a public address that Google fetches once; it has no upload, so bytes through connect would not change this.
- "Across every account": a document lives in one account, so every function acts in one.
