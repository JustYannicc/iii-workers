# signalbox-drive

A person's Google Drive as functions on the engine: find files, read what is known about one, and read Docs, Sheets, Slides and text files as text, for any Google account connected through [`signalbox-connect`](../connect).

Drive is a service of the Google suite. One Google sign-in serves Drive, [Gmail](../gmail) and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token and has no settings.

## Connect an account

Google lets no app register itself, so whoever runs the engine sets up one Google OAuth app once (connect's README, "An OAuth app for a suite"). After that, a person opens `<public_url>/connect`, ticks Google Drive under **Google**, presses **Connect Google** and agrees at Google. An account that already has Gmail shows **Turn on Google Drive** instead.

```sh
pnpm call connect::accounts::sign-in '{"service":"drive","account":"work"}'   # the link to open
```

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it.

| Function | Does |
| --- | --- |
| `drive::files::list` | Files, most recently changed first, by Drive search |
| `drive::files::get` | What is known about one file |
| `drive::files::read` | A Doc, Sheet, Slides or text file as text, up to 100,000 characters |
| `drive::files::download` | Any file as it is, base64-encoded; a Doc or Slides as PDF, a Sheet as an Excel file |

```sh
pnpm --filter signalbox-connect dev
pnpm --filter signalbox-drive dev
pnpm call drive::files::list '{"query":"name contains '\''budget'\''"}'
pnpm call drive::files::read '{"id":"<id from the list>"}'
```

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Drive is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Drive answered with an error, such as 404 for an unknown file | Read its `reason` |
| `UnexpectedAnswer` | Drive answered with something this worker cannot read | Report it |
| `NotText` | `drive::files::read` on an image, a PDF or another file that is not text | Use `drive::files::download`, or its `web_link` |
| `NotDownloadable` | `drive::files::download` on a form, a folder or another Google item with no file | Use its `web_link` |
| `AnswerTooLarge` | The file is larger than connect hands on (its `most_answer_megabytes` setting, 10 by default) | Use its `web_link` |

## Permissions

Every function only reads, so agents may call them without approval.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Drive in the Google suite: its address, scope and who is signed in |
| `src/contracts.ts` | The functions' contracts and the shape of a file |
| `src/files.ts` | The handlers |
| `tests/` | The handlers against a stand-in for connect |
