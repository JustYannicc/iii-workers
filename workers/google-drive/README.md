# google-drive

A person's Google Drive as functions on the engine, for any Google account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect), My Drive and shared drives alike:

- find files in every connected account at once, and read Docs as Markdown, Sheets as CSV, Slides and text files as text;
- make, rename, star, move, copy, trash and delete files and folders, and set their labels;
- share them and answer requests for access, run approvals, comment and reply, keep or publish versions;
- run shared drives, and follow what changed, by asking or as [events](#events).

Drive is a service of the Google suite. One Google sign-in serves Drive, [Gmail](https://github.com/JustYannicc/iii-workers/tree/main/workers/gmail) and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token.

## Install

```sh
iii call compose::add worker=google-drive worker=connect
```

## Quickstart

With a Google account connected and Drive turned on for it (see Configuration):

```sh
iii call google-drive::files::search text=budget limit=5
# { "files": [ { "id": "…", "name": "Budget 2026", "mime_type": "application/vnd.google-apps.spreadsheet",
#   "modified_at": "…", "web_link": "https://docs.google.com/spreadsheets/d/…/edit", "account": "work" } ],
#   "missed": [], "incomplete": false, "next_pages": [] }

iii call google-drive::files::read id=https://docs.google.com/document/d/<id>/edit
# { "id": "…", "name": "Plan", "mime_type": "application/vnd.google-apps.document", "format": "markdown",
#   "text": "# Plan\n…", "truncated": false }
```

## Configuration

| Setting | Default | Does |
| --- | --- | --- |
| `maxChars` | 100000 | Most characters one `google-drive::files::read` answer carries, whatever `max_chars` the caller gives; the rest follows from `next_char` |
| `pollSeconds` | 60 | How often Drive is asked for changed files, while something observes the [event](#events) |
| `eventAccounts` | `[]` | The accounts whose changed files are reported; empty for every connected account with Drive on |
| `dueLimit` | 1000 | Hold the look while this many changes wait for the engine to take them |
| `eventAttempts` | 5 | Tries at one change whose delivery stays uncertain before it is passed over |

Change it with `configuration::set` on the entry `default-google-drive` in the default Compose namespace (`google-drive` when started directly). The worker also offers google-drive::on-config-change, which re-reads its settings on the configuration worker's notice; it is denied to agents.

### Connect an account

Google lets no app register itself, so whoever runs the engine sets up one Google OAuth app once ([connect's README, "Setting up a suite that needs an OAuth app"](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#setting-up-a-suite-that-needs-an-oauth-app)), with the **Google Drive API** enabled in its Google Cloud project. Open **Connections** in iii's console. If the account is new, choose **Connect Google** and sign in. The list that opens has the services to ask for ticked. If Google Drive is off for an account, choose **Choose services** in the account's menu, tick it and approve access at Google.

Drive asks Google for two scopes, besides who signed in (`openid`, `userinfo.email`):

| Scope | For |
| --- | --- |
| `https://www.googleapis.com/auth/drive` | Everything but apps: every file the person can reach, to read, change, share, comment on and delete, and shared drives |
| `https://www.googleapis.com/auth/drive.apps.readonly` | `google-drive::apps::list` and `::get`, which accept no other scope |

> **`drive` is a restricted scope**, as `drive.readonly` already was; `drive.apps.readonly` is sensitive ([Google's classification](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)). An OAuth app may use them unreviewed while it is in testing (its test users) or internal to one Workspace organization; an app published to anyone needs Google's restricted-scope verification, and a security assessment when it stores or passes on what it reads. The non-sensitive `drive.file` would cover only files this app created or a person opened with it, which rules out searching, sharing and commenting on a person's existing files. An account connected while the worker asked for `drive.readonly` only signs in again to turn the new scopes on.

**From `drive` to `google-drive`.** The worker was called `drive`, and registered a Connect service `drive`. Connect keeps a registration and has no way to drop one yet, so an engine that ran the old worker still lists a second Google Drive on its connect page, asking for `drive.readonly`. Accounts turn on `google-drive` anew; the old entry does nothing without its worker.

```sh
pnpm call connect::accounts::sign-in '{"service":"google-drive","account":"work"}'   # the link to open
```

## Google's own tools

When Connect says an account's agents use [Google's Drive tools](https://developers.google.com/workspace/drive/api/reference/mcp), these reads go to them. Each account in a search takes its own route. A refusal, an unanswered question or an unreadable answer never sends the call on to the API. A Google question reaches the caller as `QuestionOpen`. Connect uses a separate sign-in with `drive.readonly` for the tools, which is all that reading needs.

- **Files.** `files::list` and `files::search` take `name` (Google calls it `title`), `fullText contains`, `mimeType`, comparisons of `modifiedTime`, `viewedByMeTime` or `createdTime` with a timestamp, membership in `parents`, `owners`, `readers` or `writers`, `sharedWithMe`, `starred` and `trashed`. Combine them with parentheses, `and`, `or` and `not`. A folder means its direct children. Other terms, literal backslashes and file type words such as "pdf" in names or text are refused. Use `type` or `mimeType` for file types. Only the orders `modified` and `opened` are available. A fullText search uses relevance. Lists include trash unless filtered, searches exclude it. A list passes on Google's page token, and a search has it in `next_pages`. Google warns that pages can overlap. Its tools do not say whether a shared drive was missed, so `incomplete` stays false there.
- **File details.** `files::get` has no `folder_color`. That field is null, as are `editors_can_share`, `web_link`, `description`, `created_at`, `viewed_at`, `size` and `shortcut_to` when absent. `parents` has at most one id. The worker compares Google's owner email with the sign-in for `owned_by_me` and looks at visibility and file permissions for `shared`. It needs explicit lock, star, trash and download restrictions to answer `locked`, `starred`, `trashed` and `viewers_can_copy`. Missing facts fail the read.
- **Readers.** Both `files::get` and `files::readers` require a file with an individual owner outside shared drives. Google does not say whether the account belongs to a shared drive. For `files::readers`, `drive_member` is therefore false for the files it answers. Only a last edit by this account establishes `edited_by_me`. Any other last editor leaves the read unanswered. A public link, an anyone permission or publication gives `anyone: true`. Otherwise it is null, since Google can withhold publication details.
- **Text.** `files::read` follows a shortcut and reads a Doc, Sheet, Slides or a `text/*` file. Google supplies a text representation, so `format` is `text` even for a Doc or Sheet. `left_out` warns that Google may omit text from large files and that later spreadsheet tabs may be missing. `truncated` and `next_char` refer only to the text Google supplied. Both routes keep each part below 80,000 bytes as JSON as well as the character limit. The tool gives no `blanked` flag.
- **Permissions.** `permissions::list` and `permissions::get` answer null for `allow_discovery` and `domain`. A domain's display name stays in `display_name`. The list excludes published views and refuses `published_view: true`, since Google gives no way to request those permissions.
- **Versions.** `revisions::list` and `revisions::get` answer null for `original_filename`, `size` and `modified_by`. Google gives at most a name for the editor, which cannot establish `me`. `published` is true when Google gives publication details and null otherwise. `keep_forever` is Google's pinned flag, null if absent.
- **Pages.** Google gives permissions and versions all at once. The worker divides each list into pages below 80,000 bytes. A page token for these lists works only on this route. Each page reads the list again and refuses a token when the ordered ids have changed. Start again then. Getting one item looks up its id in the list.
- **Shared drives.** `drives::list` passes on Google's page token and supports name filters with `contains`, `=` or `!=`. Both it and `drives::get` refuse `as_admin: true`. The tools omit `color` and `restrictions.admin_managed`, so both are null. Missing ids, names, creation times, visibility flags and individual restrictions are also null.
- **Comments and replies.** Both list and get read the threads that Google returns with a Doc, Sheet or Slides file. One read supplies the list, paged locally, or the requested item by id. Google can omit content from large files. A missing list fails the read. Only an explicit empty list means there are none. Neither deleted posts (`include_deleted: true`) nor changes `since` a time can be requested. The tools omit `created_at`, `deleted`, `author.email`, `author.me`, the comment's `quoted` text and the reply's `action`. These are null. Missing ids, names, text, modification times, resolution status and nested replies are null too. Writes still check the file and its posts through the API.

## Drive and the `storage` worker

Of iii's stock workers, `storage` is the layer Drive sits nearest: it keeps plain bytes in buckets (S3, GCS, R2, a local folder), and Drive is meant to become one such bucket later, through a provider seam `storage` does not have yet. `document` turns Office files into Markdown and edits nothing; an Office file from `google-drive::files::download` can go there. `browser` is the planned route for what Google's API lacks. `email` and `media` hold nothing of Drive's. What stays here is what none of them has a place for: searching Drive, Google's own formats read as text, sharing and access requests, comments and approvals, versions, labels and shared drives.

## Functions

`google-drive::files::search` asks every connected Google account with Drive on unless `account` names one; every other function takes `account` and uses the default account without it. Writes are marked so the rules can hold them; deletes are for good, and say so. Those that [ask the person first](#what-asks-first) run only on their approval.

**Finding and reading**

| Function | Does |
| --- | --- |
| `google-drive::files::search` | Files matching plain words (`text`), Drive's search language (`query`) or a `type`, newest first across accounts, each with its `account`. See `next_pages` to read on, `missed` for accounts that failed and `incomplete` for shared drives Drive could not search |
| `google-drive::files::list` | One account's files a page at a time: newest first, or by `order` as Drive's views sort (Recent: `opened`, Storage: `largest`, Shared with me: `shared`, `name`, `created`); by relevance when `query` has a fullText term |
| `google-drive::files::get` | What Drive's details panel shows: type, size, folders, owner or not, shared or not, created, last opened, star, trash, lock, folder color, who may share and copy |
| `google-drive::files::readers` | Who can read a file, as far as Google tells: whether strangers can, through the link or because it is published to the web (null when Google does not say), whether it is the account's own or in a shared drive it can read, and whether the account edited it before. The [`rules`](https://github.com/JustYannicc/iii-workers/tree/main/workers/rules) worker asks it before an agent writes into a document. |
| `google-drive::files::read` | A file by id or by its Docs, Sheets, Slides or Drive link: a Doc as Markdown, a Sheet's first tab as CSV (`left_out` says so, and what reads the others), Slides and text files as text. A shortcut is read as its file. It is fetched whole, so one larger than connect passes on fails with `AnswerTooLarge` |
| `google-drive::labels::list` | The Workspace labels on a file, with their values |

**Files and folders**

| Function | Does |
| --- | --- |
| `google-drive::files::create` | An empty folder, Google Doc, Sheet, Slides or Drawing, or a shortcut to a file (`target_id`), in My Drive or a folder that is [not shared](#what-asks-first). An organisation's default of opening new files to everyone in it is skipped |
| `google-drive::files::create-any` | The same in a shared folder or a shared drive. Asks first |
| `google-drive::files::update` | Rename, describe, star, color a folder, move between folders of the person's own, untrash; while nobody else has the file also trash it (a form through `google-forms`), lock it, let editors share or not, let viewers download, print and copy or not, unless a limit on its editors or an owner-only lock would be lost. Answers how it was in `before` |
| `google-drive::files::update-any` | Move into or out of a shared folder or a shared drive, naming the shared drive that gets or loses it; lock, sharing by editors and downloads by viewers of a file others have; the bin where others have the file, it may be published, or the account may not take it out again. Asks first |
| `google-drive::files::copy` | A copy, under a new name or in another folder that is [not shared](#what-asks-first); not of a Google Sheet, a Google Form or a shortcut |
| `google-drive::files::copy-any` | Any copy, into a shared folder too, optionally made a Google Doc, Sheet or Slides. Asks first |
| `google-drive::files::delete` | Delete for good, skipping the trash (`update` with `trashed` can be undone). Asks first |
| `google-drive::files::empty-trash::preview` | How many files are in the trash, the names of the three changed last, and a fingerprint of all of them. `google-drive::files::empty-trash` and `google-drive::drives::delete` have to be told it |
| `google-drive::files::empty-trash` | Empty the trash of My Drive or a shared drive, for good, when it still holds what the preview said. Asks first |
| `google-drive::files::generate-ids` | Ids to give files on a later create or copy |
| `google-drive::files::cse-key-service` | Which key service holds a file's client-side encryption keys, for Workspace accounts that use it; never the key service's token, a credential connect withholds before it leaves connect |
| `google-drive::labels::modify` | Add, change or remove labels, all or none. What is given for a field [replaces](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/modifyLabels) all it says, so the call names in `goes` each value that goes, of a label taken off too; `before` has the labels as they were. What a label sets off is the organisation's own rule, which Drive does not say. Asks first |

**Files as bytes** (base64 both ways. A download is as large as connect passes on: its `most_answer_megabytes` setting, 10 MB unless changed; larger fails with `AnswerTooLarge`. An upload is one multipart request, which Google means for files of 5 MB or less; resumable upload is not used)

| Function | Does |
| --- | --- |
| `google-drive::files::download` | A file as it is, by id or link; a Google Doc as PDF or Word, a Sheet as Excel or PDF, Slides as PDF or PowerPoint, a Drawing as PDF or PNG. Forms, Sites and folders fail with `NotDownloadable`. With `range` (`offset`, `length`), only those bytes of a file stored in Drive, with `part` saying where they are, so a file of any size is read in parts |
| `google-drive::files::upload` | A new file into My Drive or a folder that is [not shared](#what-asks-first), optionally made a Google Doc, Sheet or Slides. One multipart request, so a file never exists without its name |
| `google-drive::files::replace` | A new version of a file, from the bytes of another file of the person's. Asks first |
| `google-drive::revisions::download` | An earlier version of a file with bytes |
| `google-drive::revisions::restore` | Make an earlier version current, by uploading it again as the newest. Asks first; a Google Doc, Sheet or Slides refuses with `NotOffered` and its route |

Restoring a version and making a new one from another file upload bytes that were downloaded just before. Both refuse, with nothing done, where those did not come byte for byte as Drive has them, or not from Drive itself: a redirect is not followed. A person then downloads the version (under **Manage versions**) or the file in Drive and uploads it there as a new version.

A downloaded file or version, and a file read as text, says `blanked: true` when something in it was changed on the way, so it is not byte for byte what Drive sent. A part of one, asked for with `range`, fails with `UnexpectedAnswer` instead.

### What asks first

What stays the person's own, or can be taken back, runs. What reaches others, takes something from them or deletes for good is a function that runs only on the person's approval of exactly that call ([`person-approval`](https://github.com/JustYannicc/iii-workers/blob/main/packages/person-approval/README.md)): everything about sharing, approvals and comments, the labels, deleting, and these, for what the open functions refuse with `ServiceRefused` (403) before anything is changed.

| Refused by | What | Why | Instead |
| --- | --- | --- | --- |
| `::create`, `::upload`, `::copy` | A folder that is shared, is in a shared drive, or that Drive says nothing of | Everyone the folder is shared with gets the file. A copy without `parent_id` goes next to its original, so that folder is looked at | `google-drive::files::create-any`; for an upload, `google-drive::files::copy-any` from My Drive |
| `::update` | Moving a file out of or into such a folder, or a file that is somebody else's | Access comes with the folder: some get the file, others lose it | `google-drive::files::update-any` |
| `::update` | Locking or unlocking a file, and who may share, download, print or copy it, once somebody else has it | It changes what they may do | `google-drive::files::update-any` |
| `::update` | Locking or unlocking a file under a lock only its owner may take off; viewers' downloads where its editors' are limited too; either where Drive does not say | Lifting the viewers' limit [lifts the editors' too](https://developers.google.com/workspace/drive/api/guides/content-restrictions), and [a lock written anew replaces the old one](https://developers.google.com/workspace/drive/api/guides/content-restrictions). This worker cannot set either back. The function that asks sends the owner's lock and the reason along, answers in `lock_owner_only` whose lock it is then, and refuses to lock a file again where Drive does not say whose lock it has | `google-drive::files::update-any` |
| `::update` | The bin, where others have the file (a shared one, somebody else's, a shared drive's, one published to the web) or something in a folder, or Drive does not say. A folder with a folder or a Google file in it counts as not known, since one look shows neither what is in the one nor whether the other is published | They can open it for 30 days more, then it is gone for them too | `google-drive::files::update-any`, with `trashed` true and `restorable` as the refusal says |
| `::update` | The bin, for a Google Form | Drive doesn't say whether it is published | `google-forms::forms::trash` |
| `::update` | The bin, where the account may not take the file out again, or Drive does not say | After 30 days it is gone for good | `google-drive::files::update-any` |
| `::upload` | A new version of an existing file (`replace_id`) | Everyone who can open the file gets it, through its public link too | `google-drive::files::replace` |
| `::copy` | A Google Sheet | The copy brings a copy of the form it collects answers from. Google says which sheet a form fills, not the other way round, so every Sheet counts | `google-drive::files::copy-any` |
| `::copy` | A Google Form | Google doesn't say whether the copy of a published form starts out taking answers. `google-forms` may, for its own `google-forms::forms::copy` | `google-drive::files::copy-any` |
| `::copy` | Another file of Google's, such as a script or a site | Its copy may do or show more than the file | `google-drive::files::copy-any` |
| `::copy` | A shortcut | It may point to any of these | The file it points to, by its own id |
| `::upload` | Converting to a Google Sheet, unless every formula in it stays inside the sheet: UTF-8 CSV or TSV without a function, or an Excel workbook (`.xlsx`) that uses only Google's own functions that reach no address | A formula such as `=IMAGE(…)` sends what is in the sheet to an address. A workbook is looked at part by part (`src/workbook.ts`): all XML is read, a picture has to begin as one, and each part has to be what its name, its relationship and its content type say (`src/workbook-kinds.ts`). One with macros, data connections, a pivot table, links to other workbooks, more than 32 MB unpacked or anything else not known counts as a no. What Drive gets is a new file of those parts, with a printer's settings emptied. Other Office files aren't looked into. | Upload it unconverted, then `google-drive::files::copy-any` with `convert_to` |
| `google-drive::revisions::update` | Publishing a version or stopping that; no longer keeping a version for good | Anyone may read it; Drive may then delete it | `google-drive::revisions::update-any` |
| `google-drive::drives::update` | A shared drive's restrictions and theme, and acting as an administrator | It changes what its people may do; the old theme cannot be read back | `google-drive::drives::update-any` |

A call that asks says what an id does not: the file's name and type, whose permission it is and what they may do now, what a comment says and who wrote it, when a version was made, how many files are in the bin and the names of up to three. The person reads those. Once they approved, the worker reads them again and changes nothing when Drive has them otherwise (`NotWhatWasApproved`; for `::replace` and `::copy-any` `ServiceRefused` with 409): read again and ask with what it says now. A text longer than 200 characters is named by its first 150 to 200. A call that names more than the 256 characters a person is shown can hold is refused, as is a field a function does not take, by its name.

To replace a file's content or put new content into a shared folder, upload it to My Drive first, then name that file. So the bytes are never among the arguments the person approves: they read both names, the type and the size, and can open the file in Drive before they decide. For a new version the content has to come from a file of the person's own that isn't shared, so nobody else can change it in between.

`google-drive::files::update` and `google-drive::drives::update` answer in `before` how what they changed was, to set it back with. Whether a file is published to the web Drive says of the versions it lists of a Doc, Sheet, Slides or Drawing; of any other Google file it counts as not known, and of a much edited one it [may leave old versions out](https://developers.google.com/workspace/drive/api/reference/rest/v3/revisions/list), a published one among them. A file put in the bin can be taken out for [30 days](https://support.google.com/drive/answer/2375102), which `restorable_until` says; emptying the bin ends that sooner. The account may take it out when Drive says so (`capabilities.canUntrash`), when the file is its own, or in a shared drive when it may put files in the bin, since [every role that may](https://support.google.com/a/users/answer/12380484) may also restore them. What Drive says of `canUntrash` while a file is in no bin is not documented, so a no there is not taken as an answer.

A file moved into a shared drive belongs to that drive's organisation from then on, and one moved out of a shared drive [to whoever moves it](https://developers.google.com/workspace/drive/api/guides/transfer-file). The line says so, naming the drives, and the call has to say it too: `to_drive` and `from_drive`, and `owner_now` for any move of a file that is somebody else's. `to_drive` is `null` for a shared drive whose name Drive keeps from the account. Out of a shared drive its [rules end](https://support.google.com/a/users/answer/12380484), so whoever the file was shared with may get it back, unless another shared drive's rules keep them out, which the line says as well. Google moves [no folder from My Drive into a shared drive](https://developers.google.com/workspace/drive/api/guides/folder) for an app, so such a call is refused, and nothing changes; into My Drive a file from a shared drive goes only to a folder of the account's own. A move is a call of its own. A folder given away changes only its own owner: the files in it stay with theirs. A private Google account cannot give a file away through this worker, since Google wants the new owner's consent first; the person does it in Drive.

A move has to fit the 256 characters a person is shown. This is the room for all its names together, those of the file, the folders, the shared drives and an owner before:

| Move | Default account | An account named in 25 characters |
| --- | --- | --- |
| Within My Drive or one shared drive | 135 | 115 |
| Into a shared drive | 127 | 107 |
| Into one whose name is hidden | 81 | 61 |
| From a shared drive to My Drive | 100 | 80 |
| Between two shared drives | 91 | 71 |
| Between two, the new one's name hidden | 45 | 25 |

A folder leaves about 10 fewer and a file somebody else owns about 14, their address counted among the names. A move that doesn't fit is refused, and the person does it in Google Drive.

`google-drive::files::empty-trash::preview` answers a fingerprint of every file in the bin, and `google-drive::files::empty-trash` deletes nothing when it has changed. Deleting a folder deletes [what the account owns in it](https://developers.google.com/workspace/drive/api/guides/delete), or everything in a shared drive's; other people's files in it stay. Google empties the bin as it is at that moment, so a file put there between the last look and the deletion goes too. The call names up to three files, which the line may cut short, and the line says how many it does not name. So every call of it runs only once the person was shown the whole call, as on [Inbox's decision page](https://github.com/JustYannicc/iii-workers/tree/main/workers/inbox#deciding-a-held-call), on an engine that gives this worker the gate's [receipt key](https://github.com/JustYannicc/iii-workers/blob/main/packages/person-approval/README.md); any other approval is refused as `not_shown_in_full`.

A new file or copy starts out with nobody added by the organisation's default for new files (`ignoreDefaultVisibility`): in a folder of the person's own only they see it, in a shared one its people do. A Google Doc, Sheet, Slides or Form can't be replaced or give content to `::replace`: it has no bytes. Drive keeps the version before a replaced one [for 30 days, or until there are 100 newer ones](https://support.google.com/drive/answer/2409045).

`google-docs`, `google-sheets`, `google-slides` and `google-forms` make, copy, move, rename and bin their files through these functions, so the same holds there.

**Sharing**

| Function | Does |
| --- | --- |
| `google-drive::permissions::list`, `::get` | Who may do what with a file or shared drive; `published_view` also lists who may answer a Google Form once it is published |
| `google-drive::permissions::create` | Asks first: share with a person or group (Drive emails them unless `notify` is false), a domain, or anyone with the link, saying with `allow_discovery` whether search finds it for them; `transfer_ownership` to give it away |
| `google-drive::permissions::update`, `::delete` | Ask first: change a role or expiry; stop sharing. `is_drive` says that it is a shared drive itself: whoever leaves one [also loses](https://support.google.com/a/answer/7662202) what was shared with them in it. Whoever a folder is no longer shared with [keeps](https://developers.google.com/workspace/drive/api/guides/manage-sharing) what they were given in it directly |
| `google-drive::access-proposals::list`, `::get` | Requests for access waiting on a file |
| `google-drive::access-proposals::resolve` | Asks first: accept with roles, or deny, saying with `notify` whether Drive emails who asked |

**Approvals, comments, versions**

| Function | Does |
| --- | --- |
| `google-drive::approvals::list`, `::get` | Approvals on a file and each reviewer's answer |
| `google-drive::approvals::start` | Ask people to approve a file, saying with `lock_file` whether it is locked meanwhile and with `on_change` what an edit does to approvals given. Drive emails who asked and every reviewer at each step, but no reviewer [who can't open the file](https://developers.google.com/workspace/drive/api/guides/approvals), so share it first. This and the next two rows ask first |
| `google-drive::approvals::approve`, `::decline`, `::cancel`, `::comment` | Answer, withdraw or comment on an approval |
| `google-drive::approvals::reassign` | Add reviewers or hand one's part to someone else |
| `google-drive::comments::list`, `::get`, `::create`, `::update`, `::delete` | Comments on a file, with their replies. Writing, changing and deleting one ask first; deleting takes everyone's replies along |
| `google-drive::replies::list`, `::get`, `::create`, `::update`, `::delete` | Replies to a comment; a reply can resolve or reopen it. Writing, changing and deleting one ask first |
| `google-drive::revisions::list`, `::get` | A file's versions |
| `google-drive::revisions::update` | Keep a version of a file with bytes forever |
| `google-drive::revisions::update-any` | Publish a Google file's version to the web, or stop; no longer keep a version. Asks first |
| `google-drive::revisions::delete` | Delete a version of a file with bytes, for good. Asks first |

**Shared drives and the account**

| Function | Does |
| --- | --- |
| `google-drive::drives::list`, `::get` | Shared drives, optionally as a domain administrator (`as_admin`) |
| `google-drive::drives::create` | A shared drive; the same `request_id` on a retry cannot make a second |
| `google-drive::drives::update`, `::hide`, `::unhide` | Rename or recolor, answering how it was in `before`; hide from or show in the default view |
| `google-drive::drives::update-any` | Restrict (members only, domain only, no downloads for viewers, who shares folders), give a theme, or change one as an administrator. Asks first |
| `google-drive::drives::delete` | Delete a shared drive for good, with what is in its bin, as `google-drive::files::empty-trash::preview` said it; `with_items` deletes everything in it (administrators). Asks first |
| `google-drive::about::get` | Who the account is, its space and use |
| `google-drive::apps::list`, `::get` | Apps connected to Drive, optionally only those that open some file types |
| `google-drive::changes::start`, `::list` | What changed since a token, and the token for next time |
| `google-drive::operations::get` | The state of a long-running Drive operation |

```sh
pnpm --filter connect dev
pnpm --filter google-drive dev
pnpm call google-drive::files::search '{"text":"budget"}'
pnpm call google-drive::files::read '{"id":"https://docs.google.com/document/d/<id>/edit"}'
```

How the search is built:

- `text` becomes `(name contains '…' or fullText contains '…')`, with `'` and `\` escaped. Content search alone matches whole words only, so a name such as `Budget_2026` is found by its name.
- `query` is passed as Drive wrote it, in parentheses, so its `or` stays inside.
- Trashed files are left out.
- Drive refuses to sort a search with a fullText term ([Drive's errors](https://developers.google.com/workspace/drive/api/guides/handle-errors)) and answers it by relevance. Such a search takes each account's `limit` most relevant files and sorts those by date. Without words Drive sorts, newest first.
- `limit` applies to each account. With three accounts, the default of 20 can return up to 60 files. Each answer stays under 80,000 bytes, including the account names, failures and tokens.
- For each entry in `next_pages`, repeat the search with that `account` and its `page_token` unchanged. Keep the same search terms and `limit`. A token without an account fails before the worker asks Drive. Even an empty page can have a next one.
- When part of a page did not fit, `left_out` counts its remaining files. The token then carries an offset and a fingerprint so the worker can read that page again before moving on. If the files changed order, start a fresh search. If one file cannot fit by itself, `oversized_file` gives its `account` and `id` for `google-drive::files::get`. Keep following `next_pages` for the files after it. A list of accounts and tokens too large to fit fails with status 413.
- `incomplete` means Drive skipped some shared drives. It can be false even when `next_pages` has entries.
- A file two connected accounts can both see comes once for each account: either can read it.

**What the API cannot do yet.** Each of these is a function that fails with `NotOffered`, naming why and the route planned, so a caller sees the gap rather than nothing:

| Function | Why not yet | Planned route |
| --- | --- | --- |
| `google-drive::folders::download` | No zip in Google's API, and the worker does not zip yet | Each file through `google-drive::files::download`, zipped in the worker |
| `google-drive::revisions::restore` for a Google Doc, Sheet or Slides | The API cannot restore a Google file's version | The browser route, on the file's version history |
| `google-drive::activity::list` | Drive Activity API is on `driveactivity.googleapis.com` | That API (scope `drive.activity.readonly`) once connect reaches a second address |
| `google-drive::label-definitions::list` | Drive Labels API is on `drivelabels.googleapis.com` | That API (scope `drive.labels.readonly`), the same way |
| `google-drive::files::create-app` | No API makes Sites or My Maps; Apps Script is on `script.googleapis.com` | The browser route; the Apps Script API once connect reaches a second address |
| `google-drive::access::request`, `google-drive::users::block`, `google-drive::spam::list`, `google-drive::files::report`, `google-drive::settings::get`, `google-drive::settings::update`, `google-drive::computers::list`, `google-drive::signatures::request`, `google-drive::apps::install` | Not in Google's API | The browser route |

The browser route is iii's stock `browser` worker driving drive.google.com in a browser profile where the account is signed in, behind the same function, so a caller cannot tell the difference. It needs a person to sign in to Google once in that profile, and that person's consent to an agent acting through their signed-in browser.

Not possible from a server at all: making files available offline, scanning with the phone's camera, printing, and Drive for desktop's sync, which belong to a person's own device (`google-drive::files::download` covers printing).

## Events

`google-drive::on-file-changed` reports one file or folder that changed in a connected account, Google Docs, Sheets and Slides included, since each is a Drive file:

| Field | Holds |
| --- | --- |
| `account`, `file_id` | Whose Drive, and the file or folder. Read it with `google-drive::files::get` (`id`, `account`) |
| `kind` | `created`, `shared`, `changed`, `trashed`, `restored` or `removed`, as below |
| `at` | When Google recorded the change |
| `event_id` | The account, the file and that time: the same for the same change in every copy of the worker |
| `mime_type` | Its type, such as `application/vnd.google-apps.spreadsheet` or `application/vnd.google-apps.folder`. Filter on it |
| `modified_at` | When anyone last modified the file. Well before `at`, the change was probably not an edit |
| `modified_by_me` | Whether the account itself made that last modification, by the person's hand or through this worker. It doesn't say who shared, trashed or starred the file, so an automation that does one of these to a file is called again and can't tell by this field |
| `drive_id` | The shared drive it is in; left out in My Drive |

It never carries a name, a link, a folder or a person, and Google isn't asked for them. The last four are left out when Google doesn't say them, and always for a file that is `removed`, which can no longer be read either.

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

Google pushes changes only to a public HTTPS address, so the worker reads each account's [change log](https://developers.google.com/workspace/drive/api/guides/about-changes) from the last page token: one request per account every `pollSeconds`, only while something observes. A request costs 100 of the [325,000 quota units](https://developers.google.com/workspace/drive/api/guides/limits) Google gives an account a minute, so the default uses 100 a minute. With more than 25 changes waiting, it reads on a page a second, about 6,000 a minute. `google-drive::on-file-changed::poll` is that look; call it to look now. When Google refuses (403 or 429 for its limits, 5xx), that account waits as long as Google asked, and longer after each refusal in a row, up to 30 minutes; the others go on.

**What `kind` can tell.** The log says how a file stands now, not what was done to it. The kind comes from Google's times and a short memory of the last 200 new and 200 trashed files. Once more than 200 new files have come, one whose date is older than those remembered comes as `changed` instead of `created` or `shared`; it is still reported.

| Kind | Means | What it can't tell |
| --- | --- | --- |
| `created` | Made after the watch began, by anyone, where the account sees it | It goes by the file's own date. One uploaded with a date from before the watch, as sync programs do, or with one in the future, comes as `changed`. One made since the watch began that only now comes into the account's sight, such as by a move, comes as `created`, unless more than 200 newer files have come since |
| `shared` | Shared with the account after the watch began | Who shared it |
| `trashed` | It is in the trash. A file that changes while it is there comes as `trashed` again | Who trashed it |
| `restored` | Back from the trash | One trashed before the watch began, or more than 200 trashed files ago, comes as `changed` |
| `removed` | Deleted for good, or the account lost access | Which of the two: Google doesn't say |
| `changed` | Anything else: an edit, a new name, a move, a star, who it is shared with, or the person opening it for the first time | Which of them. Google's documentation doesn't say whether a comment counts |

What a subscriber may rely on:

- **At least once.** The page token in `state` moves only after every change behind it was sent: act once per `event_id`. If a delivery fails and the file changes again before the next look, a new file can come as `created` twice, under two ids, and one that was trashed and brought back as `trashed`, then `changed`.
- **One event per file and look, however often it was saved.** The log keeps only a file's newest entry, so the saves of a Doc being written are one event a look, and a file somebody writes in for an hour is up to 60. What happened in between isn't reported: a file made and deleted between two looks is only `removed`. A longer `pollSeconds` means fewer events.
- **A change to a folder can be many.** When who may open a folder changes, Google logs every file in it by itself.
- **Shared drives only in part.** The worker reads the account's own log. For a member of a shared drive, Google puts its files there [depending on how the person uses them](https://developers.google.com/workspace/drive/api/guides/about-changes) and says not to rely on it. By its documentation, a file that moves into a shared drive comes once more, as `changed` here, and then maybe never again. To follow a whole shared drive, use `google-drive::changes::start` and `google-drive::changes::list` with its `drive_id`. A shared drive that is joined, renamed or left is no file and isn't reported.
- **While nothing observes, nothing is lost:** Google says page tokens don't expire, so the first subscriber back gets each file that changed meanwhile, once. If Drive refuses a token anyway (400, 404 or 410) and takes a new one, the event starts again from now (`token_dropped` on the look's wide event); if it refuses the new one too, the look fails and the old token is kept. While others observe, one that is away misses what they got.
- **A first look starts from now** and reports nothing that was there before. When an account's name is given to another Google account, the event starts from now there too (`account_changed`); renamed, it starts from now under its new name.
- **Bounded.** An event the engine refused stays due until it goes out; one that may have been sent is tried `eventAttempts` times, then passed over with `gave_up`. While `dueLimit` events wait, the look is held and says `due_full`. An entry of the log that can't be read is skipped and named under `unreadable`.
- **Gone with the account.** The records in `state` hold Google's page token, the account's name, a hash of Google's id of the person, short hashes of the remembered files and the ids of events still to be sent. They are deleted when the person removes the account on Connections, through [`removed-accounts`](https://github.com/JustYannicc/iii-workers/tree/main/packages/removed-accounts).

`live/events.ts` proves it on a scratch engine against a stand-in for Drive: files made in two accounts, one saved 20 times, trashed, brought back and deleted, and one made around a restart of the worker, each change once, with no file's name in an event or in the engine's logs. It hasn't been run against a real Google account. `shared` is covered by tests only.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `NotDownloadable` | `google-drive::files::download` or `::revisions::download` on a form, a site, a folder or a Google file's version, which have no file to download | Open its `web_link` |
| `WholeOnly` | `google-drive::files::download` with `range` on a Google Doc, Sheet, Slides or Drawing, which Drive exports whole | Download it without `range` |
| `AnswerTooLarge` | The file is larger than connect passes on | Raise connect's `most_answer_megabytes`, or open the `web_link` |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Drive is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Drive answered with an error, such as 404 for an unknown file, 403 when the Drive API is not enabled, or an export over Drive's 10 MB limit | Read its `reason` |
| `UnexpectedAnswer` | Drive answered with something this worker cannot read | Report it |
| `NeedsPersonApproval` | The function asks first and the person has not approved exactly this call | Ask the person; its `reason` says which case it is |
| `NotWhatWasApproved` | Drive has something else than the approved call says; nothing was changed | Read it again and ask with what it says now |
| `NotOffered` | A capability the API cannot serve yet; `reason` says why, `route` what is planned | Tell the person; use the `web_link` meanwhile |
| `NotText` | `google-drive::files::read` on a PDF, an image, an Office file or another file that is not text, or on a folder, form or site, which has no content to read | Fetch its bytes with `google-drive::files::download`, or open its `web_link`; list a folder with `query` `'<id>' in parents` |

A search across accounts fails only when every account asked failed; otherwise the accounts that failed are in `missed`, with a `sign_in_url` when a person has to sign in again.

## Permissions

No function is open to agents without approval ([`iii-permissions.yaml`](iii-permissions.yaml)), as for Gmail: the reads show a person's files, names and addresses, and the writes change, share and delete them. Listed there are only the lines a person reads before they approve a call (`…::describe`), which change nothing. Every write is marked `writes`, so the rules can hold writes on some accounts when they land.

The worker itself holds the functions that [ask first](#what-asks-first) to the person's approval, and refuses without it. Keep them in approval-gate's `always_ask`, where no mode or grant lifts it. A write runs without asking when it reaches nobody and can be taken back; none looks whether a file it renames or describes is somebody else's, who then sees the new name.

## What is not here, and why

- **Large files.** A download larger than connect passes on (10 MB unless its `most_answer_megabytes` setting says otherwise) fails with `AnswerTooLarge`. Uploads use one multipart request, which Google means for files of 5 MB or less; Drive's resumable upload, for larger files, is not used.
- **Links with a `resourcekey`.** Some files shared by link before 2021 need the key in a header, and connect sends no headers per call; such a file answers 404.
- **Push notifications** (`files.watch`, `changes.watch`, `channels.stop`). They need a public HTTPS address that Google calls; the [event](#events) covers the same need by asking.
- **Team drives** (`teamdrives.*`). Google replaced them with shared drives ([`drives`](https://developers.google.com/workspace/drive/api/reference/rest/v3/teamdrives)), which are here.
