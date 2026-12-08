# drive

A person's Google Drive as functions on the engine: search every connected Google account at once, page through one, read what is known about a file, and read Docs as Markdown, Sheets as CSV, Slides and text files as text, for any Google account connected through [`signalbox-connect`](../connect). My Drive and shared drives alike.

Drive is a service of the Google suite. One Google sign-in serves Drive, [Gmail](../gmail) and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token.

## Drive and the `storage` worker

iii's stock `storage` worker keeps plain bytes in buckets (S3, GCS, R2, a local folder). Drive is meant to become one such bucket later, for files as bytes, which needs a provider seam in `storage` and connect passing binary answers on. What stays here is what `storage` has no place for: searching Drive, reading Google's own formats as text, shared drives and shortcuts. Office files in Drive go to the stock `document` worker, which turns them into Markdown, once their bytes can travel.

## Connect an account

Google lets no app register itself, so whoever runs the engine sets up one Google OAuth app once (connect's README, "An OAuth app for a suite"), with the **Google Drive API** enabled in its Google Cloud project. After that, a person opens `<public_url>/connect`, ticks Google Drive under **Google**, presses **Connect Google** and agrees at Google. An account that already has Gmail shows **Turn on Google Drive** instead.

Drive asks Google for one scope, besides who signed in (`openid`, `userinfo.email`):

| Scope | For |
| --- | --- |
| `https://www.googleapis.com/auth/drive.readonly` | Reading every file's metadata and content, in My Drive and shared drives |

```sh
pnpm call connect::accounts::sign-in '{"service":"drive","account":"work"}'   # the link to open
```

## Functions

Every function reads and changes nothing. `drive::files::search` asks every connected Google account with Drive on unless `account` names one; the others take `account` and use the default account without it.

| Function | Does |
| --- | --- |
| `drive::files::search` | Files matching plain words (`text`), Drive's search language (`query`) or a `type`, newest first across accounts, each with its `account`; accounts that could not be asked are in `missed`, and `incomplete` says Drive could not search every shared drive |
| `drive::files::list` | One account's files a page at a time, most recently changed first, or by relevance when `query` has a fullText term |
| `drive::files::get` | What is known about one file |
| `drive::files::read` | A file by id or by its Docs, Sheets, Slides or Drive link: a Doc as Markdown, a Sheet's first sheet as CSV, Slides and text files as text. A shortcut is read as its file |

```sh
pnpm --filter signalbox-connect dev
pnpm --filter drive dev
pnpm call drive::files::search '{"text":"budget"}'
pnpm call drive::files::read '{"id":"https://docs.google.com/document/d/<id>/edit"}'
```

How the search is built:

- `text` becomes `(name contains '…' or fullText contains '…')`, with `'` and `\` escaped. Content search alone matches whole words only, so a name such as `Budget_2026` is found by its name.
- `query` is passed as Drive wrote it, in parentheses, so its `or` stays inside.
- Trashed files are left out.
- Drive refuses to sort a search with a fullText term ([Drive's errors](https://developers.google.com/workspace/drive/api/guides/handle-errors)) and answers it by relevance. Such a search takes each account's `limit` most relevant files and sorts those by date. Without words Drive sorts, newest first.
- A file two connected accounts can both see comes once for each account: either can read it.

## Settings

| Setting | Default | Does |
| --- | --- | --- |
| `maxChars` | 100000 | Characters `drive::files::read` returns when the caller gives no `max_chars`; the rest is cut and `truncated` is true |

Change it with `configuration::set` on the entry `drive`. The worker also offers drive::on-config-change, which re-reads its settings on the configuration worker's notice; it is denied to agents.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Drive is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Drive answered with an error, such as 404 for an unknown file, 403 when the Drive API is not enabled, or an export over Drive's 10 MB limit | Read its `reason` |
| `UnexpectedAnswer` | Drive answered with something this worker cannot read | Report it |
| `NotText` | `drive::files::read` on a PDF, an image, an Office file or another file that is not text, or on a folder, form or site, which has no content to read | Open its `web_link`; list a folder with `query` `'<id>' in parents` |

A search across accounts fails only when every account asked failed; otherwise the accounts that failed are in `missed`, with a `sign_in_url` when a person has to sign in again.

## Permissions

Every function only reads, but what it reads is a person's files, so no function is open to agents without approval ([`iii-permissions.yaml`](iii-permissions.yaml)), as for Gmail.

## What is not here, and why

- **PDFs, images and Office files.** Reading them needs their bytes, and connect passes on JSON or text only.
- **Links with a `resourcekey`.** Some files shared by link before 2021 need the key in a header, and connect sends no headers per call; such a file answers 404.
- **Writing**: creating, copying, moving, sharing, commenting, deleting. It needs a wider scope (`drive.file` or `drive`), and adding a scope makes every account sign in again, so it waits until a write function is built.
- **Comments, permissions, revisions, changes, shared-drive administration, approvals, labels and the rest of the Drive API.** They were generated tools, never called, and are not carried over: no generated-tool importer is planned. Each is added by hand as a function when someone wants it.
- **Watching for changes.** Drive's push notifications need a public HTTPS address that Google calls.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Drive in the Google suite: its address, scope and who is signed in |
| `src/contracts.ts` | The functions' contracts and the shape of a file |
| `src/links.ts` | Ids and the Docs, Sheets, Slides and Drive links they are taken from |
| `src/drive.ts` | Drive's answers, one page of files, and its search language |
| `src/files.ts` | Listing, getting and reading files in one account |
| `src/search.ts` | Searching every account |
| `src/settings.ts` | What a person can change while the worker runs |
| `live/fake.ts` | Drive for the local proof (`packages/google-suite`, "Proving a Google worker") |
| `tests/` | The handlers against a stand-in for connect |
