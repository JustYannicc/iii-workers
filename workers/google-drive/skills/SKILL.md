---
name: google-drive
description: >-
  Finds, reads and manages files in a person's Google Drive across all their Google accounts: search, read Docs as Markdown and Sheets as CSV, create, move, copy, trash and share files, answer access requests, run approvals, comment, keep versions and manage shared drives. It reports changed files as an event. Use it whenever a person's Drive files are involved, or something should happen when a file is created, shared, changed or removed.
---

# google-drive

This worker is Google Drive as functions, My Drive and shared drives alike. Each function acts in a Google account that a person connected by signing in through `connect`; the worker holds no token. A person can connect several Google accounts and name each, such as `personal` and `work`. `google-drive::files::search` looks in all of them unless one is named; every other function takes the name as `account` and uses the default account when it is left out.

It needs `connect` on the same engine and a Google account with Drive turned on. What reaches others, takes something from them or deletes for good waits for the person's approval of exactly that call; the open functions refuse it and name the one that asks.

## When to Use

- A person asks for a document and does not say where: `google-drive::files::search` with plain words as `text`. Each result names its `account`; pass it on to the next call.
- Dates, owners or folders: `query` in Drive's own language, such as `'<folder id>' in parents` or `modifiedTime > '2026-11-01T00:00:00'`.
- What a document says, or a pasted Docs, Sheets, Slides or Drive link: `google-drive::files::read` with the id or the link. It returns at most the worker's `maxChars` setting (100,000 unless changed), or fewer with `max_chars`; when `truncated`, pass `next_char` back as `from_char` for the rest.
- A person wants a file as it is, or to put one into Drive: `google-drive::files::download` (a Google file as PDF or Office) or `google-drive::files::upload`. Both that and `google-drive::files::copy` keep to the person's own Drive. For a shared folder, a copy of a Google Sheet or Form, or a Sheet made from a file the upload refuses, use `google-drive::files::copy-any`; for new content in an existing file, upload it as a file of its own and use `google-drive::files::replace`. Those two wait for the person's approval.
- Tidying: `google-drive::files::create` for a folder, an empty Doc or a shortcut, `google-drive::files::update` to rename, star, color, move (`add_parents` alone, the file leaves its folder), trash or lock; `before` answers how it was. Where others are concerned (a shared folder, their file, their rights) it refuses: `google-drive::files::create-any` and `google-drive::files::update-any` ask the person.
- Drive's own views are `google-drive::files::list` queries: Shared with me `sharedWithMe`, Starred `starred = true`, Trash `trashed = true`; Recent and Storage are `order` `opened` and `largest`.
- Sharing: `google-drive::permissions::create` with `type` `user` and an email; Drive emails them unless `notify` is false. For `anyone` or a `domain`, say with `allow_discovery` whether search finds it. `google-drive::access-proposals::list` shows who asked for access.
- Review: `google-drive::comments::list` for open comments; `google-drive::replies::create` with `action` `resolve` closes one. `google-drive::approvals::start` asks named people to approve a file; share it with them first, and say with `lock_file` and `on_change` what happens to edits. Each of these but the lists asks the person first.
- A call that asks: give `file_name`, `mime_type` and the other `…_now` fields exactly as this worker's reads answer them (`google-drive::files::get`, `google-drive::permissions::list`, `google-drive::comments::get`), a text longer than 200 characters by its first 150 to 200. `NotWhatWasApproved` means Drive has something else by now: read again, then ask again.
- Something should happen when a file, Doc, Sheet or folder changes: observe `google-drive::on-file-changed` ([Observing events](#observing-events)).
- Following one whole shared drive: `google-drive::changes::start` with its `drive_id` once, keep the token, then `google-drive::changes::list` with it and keep `new_start_page_token`.
- `AccountNotFound` or `SignInRequired`, or an account in a search's `missed` with a `sign_in_url`: give the person that link. If the reason says Drive is not turned on, the link turns it on.

## Boundaries

- `google-drive::files::read` reads text only: PDFs, images and Office files fail with `NotText`; fetch their bytes with `google-drive::files::download` instead. Bytes travel base64, up to connect's answer size (10 MB unless changed); larger fails with `AnswerTooLarge`: read a file stored in Drive in parts with `range` (`offset`, `length`; `part.total` says how far to go), or give the person the `web_link`. A Google file is exported whole and fails with `WholeOnly` given `range`. A folder, form or site has nothing to read or download. For a public web page, use `web::fetch` with `format: "markdown"` and `offset: 0` (the reader's skill says when `reader::read` reads it instead).
- Some things a person does in Drive are not in Google's API yet: activity, label definitions, requesting access, blocking, spam, reporting, settings, backed-up computers, eSignature, installing apps, Sites and My Maps, zipping a folder, restoring a Google file's version. Their functions fail with `NotOffered`, whose `reason` and `route` say why and what is planned; tell the person rather than retrying.
- `google-drive::files::delete`, `google-drive::files::empty-trash`, `google-drive::revisions::delete` and `google-drive::drives::delete` cannot be undone. Prefer `google-drive::files::update` with `trashed` true unless the person asked for deletion: it answers in `restorable_until` how long the file can come back. Where others have the file, or it is a folder with a folder or a Google file in it, it refuses and says how `google-drive::files::update-any` asks the person; a form goes through `google-forms::forms::trash`. Before emptying the bin, call `google-drive::files::empty-trash::preview` and pass its answer on; before deleting a shared drive, call it with `drive_id` for `files_in_bin` and `bin_fingerprint`.
- Making someone owner needs `transfer_ownership` true and `owner_now`, and moves the file out of the person's control; a private Google account cannot do it here. Moving a file into a shared drive gives it to that drive's organisation (`to_drive`), and moving it out makes it the account's (`from_drive`). A folder in My Drive cannot be moved into a shared drive here.
- In a comment, write each address with a space on both sides: one that could be missed is refused.
- Words found by content come back in Drive's order of relevance per account, then newest first; narrow the words rather than raising `limit`. When `incomplete` is true, Drive skipped some shared drives.
- `google-drive::files::search` takes `limit` per account. Before saying you found everything, follow every entry in `next_pages` even after an empty page. Repeat the same search and limit with that `account` and its whole `page_token`. Where `left_out` counts files that did not fit, the token resumes that page. If the page changed, start over. Use `oversized_file` with `google-drive::files::get` for a file too large to include by itself.
- `google-drive::files::list` and other lists page with `next_page_token`.
- Trashed files are left out of a search, not of a list.
- `blanked: true` on a downloaded file or version, or on a text read: something in it was changed on the way, so it is not byte for byte Drive's. Tell the person, and never upload it in place of the original. A part (`range`) fails with `UnexpectedAnswer` instead, and `google-drive::files::replace` and `google-drive::revisions::restore` refuse such content with nothing done.

## Functions

- `google-drive::files::search`, `google-drive::files::list`, `google-drive::files::get`, `google-drive::files::read` — find files, and read one's details or text.
- `google-drive::files::readers` — whether strangers can read a file, whose it is, and whether the account edited it before.
- `google-drive::files::create`, `google-drive::files::update`, `google-drive::files::copy` — make and change files and folders of the person's own, without their bytes.
- `google-drive::files::create-any`, `google-drive::files::update-any`, `google-drive::files::copy-any`, `google-drive::files::delete`, `google-drive::files::empty-trash` — ask first: the same where others have the folder or the file, and deleting for good; emptying the bin needs an approval of the whole call, not only its line.
- `google-drive::files::empty-trash::preview` — what emptying the bin would delete.
- `google-drive::files::generate-ids`, `google-drive::files::cse-key-service` — ids for later creates; which key service holds a file's client-side encryption keys (never its token).
- `google-drive::labels::list`, `google-drive::labels::modify` — Workspace labels on a file; changing them asks first, and names in `goes` each value that a field or a label taken off no longer says.
- `google-drive::permissions::list`, `google-drive::permissions::get`, `google-drive::permissions::create`, `google-drive::permissions::update`, `google-drive::permissions::delete` — who a file or shared drive is shared with; every change asks first.
- `google-drive::access-proposals::list`, `google-drive::access-proposals::get`, `google-drive::access-proposals::resolve` — requests for access; answering one asks first.
- `google-drive::approvals::list`, `google-drive::approvals::get`, `google-drive::approvals::start`, `google-drive::approvals::approve`, `google-drive::approvals::decline`, `google-drive::approvals::cancel`, `google-drive::approvals::comment`, `google-drive::approvals::reassign` — approvals on a file; every step emails people and asks first.
- `google-drive::comments::list`, `google-drive::comments::get`, `google-drive::comments::create`, `google-drive::comments::update`, `google-drive::comments::delete` — comments on a file; writing asks first.
- `google-drive::replies::list`, `google-drive::replies::get`, `google-drive::replies::create`, `google-drive::replies::update`, `google-drive::replies::delete` — replies, which can resolve or reopen a comment; writing asks first.
- `google-drive::revisions::list`, `google-drive::revisions::get`, `google-drive::revisions::update`, `google-drive::revisions::update-any`, `google-drive::revisions::delete` — a file's versions: keep one; publish, stop keeping or delete one, which ask first.
- `google-drive::drives::list`, `google-drive::drives::get`, `google-drive::drives::create`, `google-drive::drives::update`, `google-drive::drives::hide`, `google-drive::drives::unhide`, `google-drive::drives::update-any`, `google-drive::drives::delete` — shared drives; the last two, restrictions and deleting, ask first.
- `google-drive::about::get`, `google-drive::apps::list`, `google-drive::apps::get`, `google-drive::changes::start`, `google-drive::changes::list`, `google-drive::operations::get` — the account, its apps, what changed, long operations.
- `google-drive::on-file-changed` — event: a file or folder created, shared, changed, trashed, brought back or removed.
- `google-drive::files::download`, `google-drive::files::upload`, `google-drive::files::replace`, `google-drive::revisions::download`, `google-drive::revisions::restore` — files and earlier versions as bytes, both ways; restoring a Google file's version refuses with `NotOffered`.
- Not possible yet, each failing with `NotOffered`: `google-drive::folders::download`, `google-drive::activity::list`, `google-drive::label-definitions::list`, `google-drive::files::create-app`, `google-drive::access::request`, `google-drive::users::block`, `google-drive::spam::list`, `google-drive::files::report`, `google-drive::settings::get`, `google-drive::settings::update`, `google-drive::computers::list`, `google-drive::signatures::request`, `google-drive::apps::install`.

## Observing events

`google-drive::on-file-changed` is called once per changed file or folder of a connected account, with `account`, `file_id`, `kind` (`created`, `shared`, `changed`, `trashed`, `restored`, `removed`), `at`, `event_id` and, unless it is removed, usually `mime_type`, `modified_at` and `modified_by_me` (the account itself made the last modification, the person's own included: skip those to not react to your own edits; it says nothing about sharing, starring or trashing, so before doing one of these check whether it is already done). It holds no name: read the file with `google-drive::files::get`; a removed one can't be read. `changed` covers edits, renames, moves, stars and sharing alike. Events come up to `pollSeconds` (60) after the change, at most one per file and look, and can come twice (act once per `event_id`). Files in shared drives are reported only in part. Observe it rather than polling `google-drive::changes::list`.

```ts
worker.registerFunction("budget::on-sheet", async ({ input }) => {
  // It only reads the sheet: writing to it would be a change, and call this again.
  await recalculate(input.account, input.file_id);
  return null;
});
worker.observe(
  {
    function_id: "google-drive::on-file-changed",
    filters: {
      "input.mime_type": { $eq: "application/vnd.google-apps.spreadsheet" },
    },
    capture: ["input"],
  },
  "budget::on-sheet"
);
```
