# google-slides

A person's Google Slides as functions on the engine: describe and read a presentation, render a slide, and make, move, fill, style and delete slides, shapes, images and tables, for any Google account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

Slides is a service of the Google suite. One Google sign-in serves Slides, [Gmail](https://github.com/JustYannicc/iii-workers/tree/main/workers/gmail), [Drive](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-drive) and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token.

**iii's stock workers.** None is a layer for this: iii's `document` worker turns Office files (a `.pptx`) into Markdown and edits nothing, and has no seam for another backend, so everything here is this worker's own. A deck as plain text is also `google-drive::files::read`, and a `.pptx` from `google-slides::presentations::export` can go to `document::to-markdown`.

## Install

```sh
iii call compose::add worker=google-slides worker=connect worker=google-drive
```

`google-drive` does what Drive keeps for a presentation: creating, copying, renaming, the bin and downloading; without it those functions fail with `ServiceUnavailable`.

## Quickstart

With a Google account connected and Google Slides turned on for it (see Configuration):

```sh
iii call google-slides::presentations::read presentation_id=<id from the deck link>
# { "presentation_id": "…", "title": "Q4 review", "truncated": false, "next_slide": null,
#   "slides": [ { "object_id": "…", "notes": "…", "notes_object_id": "…",
#     "texts": [ { "object_id": "…", "text": "Q4 review", "row": null, "column": null } ] } ] }

iii call google-slides::notes::update presentation_id=<id> slide_id=<object id> text='Open with the numbers.'
# { "before": { "text": "…" }, "notes_object_id": "…", "presentation_id": "…", "revision_id": "…" }
```

## Configuration

Changed in iii while the worker runs (the package README of `iii-effect`, "Settings").

| Setting | Default | For |
| --- | --- | --- |
| `slideLimit` | 50 | Most slides one answer of `google-slides::presentations::get` describes; the rest comes with `next_slide` passed back as `from_slide` |
| `elementTextLimit` | 200 | Most characters of each element's text in a description, by `google-slides::presentations::get` or `google-slides::pages::get` |
| `textLimit` | 100,000 | Most characters of text one answer of `google-slides::presentations::read` holds, notes included; the slides after it come with `next_slide` |

A description or reading of a presentation stays below 80,000 bytes of JSON, including the title and any layouts. A slide that would put it over the limit starts the next part. If the first slide alone is too large, the worker shortens its text. If the presentation details or the slide without text still do not fit, the call fails with `UnexpectedAnswer` because there is no way to continue within a slide.

### Connect an account

Whoever runs the engine sets up one Google OAuth app once ([connect's README, "Setting up a suite that needs an OAuth app"](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#setting-up-a-suite-that-needs-an-oauth-app)) and turns on the **Google Slides API** and the **Google Drive API** (which makes a new presentation) in its Cloud project. Open **Connections** in iii's console. If the account is new, choose **Connect Google** and sign in. The list that opens has the services to ask for ticked. If Google Slides is off for an account, choose **Choose services** in the account's menu, tick it and approve access at Google.

```sh
pnpm call connect::accounts::sign-in '{"service":"google-slides","account":"work"}'   # the link to open
```

For the Slides API, the worker asks for one scope besides who signed in: `https://www.googleapis.com/auth/presentations`, to see, edit, create and delete every presentation the person can open. `presentations.readonly` would not cover the changes; `drive.file` would reach only decks this app made or a person picked. Images are fetched by Google from a public address, which needs no Drive scope.

### Google's own tools

`presentations::export` passes Drive's questions back as `QuestionOpen` and keeps Google's warning about missing text in `left_out`. On these accounts, creating, copying, renaming or trashing a presentation stops before a Drive request.

For an account whose agents use [Google's own tools](https://developers.google.com/workspace/slides/api/reference/mcp), enable the Google Slides MCP service (`slidesmcp.googleapis.com`) in the Cloud project. The separate sign-in for agents asks for `presentations.readonly` alone, one of the scopes [each of the two tools takes](https://developers.google.com/workspace/slides/api/reference/mcp).

| Function | Tool | What comes back |
| --- | --- | --- |
| `presentations::get` | `read_presentation` | The same title, edit link, revision, locale, page size, layouts and slides. `slides_truncated` says more slides follow. Each element has `text_truncated` for its own text. |
| `presentations::read` | `read_presentation` | The same slide and object ids, shape text, table cells and speaker notes. `truncated` says text was cut or more slides follow. |
| `pages::get` | `read_slide_page` | The same page id and type, layout and notes ids, skipped flag and elements, including `text_truncated`. |

All three take the same inputs. For both presentation functions, pass `next_slide` back as `from_slide` to continue. Each call reads the requested fields of the whole deck and selects the part locally. Google documents no separate signal for a partial deck. A missing or unreadable `content`, or an id that does not match the request, fails with `UnexpectedAnswer`.

A question from Google reaches the caller as `QuestionOpen`. A refusal by the person, an administrator or a quota limit returns `ToolRefused`. A tool that connect does not yet know returns `ToolNotListed`. None of these sends a request to the API.

`pages::thumbnail` still needs the API. Google's thumbnail tool gives a link that lets anyone holding it see the slide. The worker does not fetch or return that link on the tools route. Changes and the reads they depend on also still need the API. Connect can refuse them when the account requires tools.

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it. Every change is one `presentations.batchUpdate`, applied whole or not at all, and answers the presentation's `revision_id` after it.

| Function | Does |
| --- | --- |
| `google-slides::presentations::get` | Title, page size, layouts, and each slide's elements: kind, position and size in points, the start of their text |
| `google-slides::presentations::read` | Every slide's text in order with object ids, table cells, and speaker notes |
| `google-slides::pages::get` | One slide, layout or master, described as above |
| `google-slides::pages::thumbnail` | A PNG of a slide, as base64, at most 8 MB |
| `google-slides::presentations::create` | A new presentation with one slide (through `google-drive`) |
| `google-slides::presentations::batch-update` | Google's own batchUpdate requests, for a change the functions below do not make ([which](#what-runs)) |
| `google-slides::slides::create` | Adds a slide, on a predefined layout or one of the deck's |
| `google-slides::slides::move` | Moves slides to a position, keeping their order |
| `google-slides::objects::delete` | Deletes a slide or element |
| `google-slides::objects::duplicate` | Copies a slide or element |
| `google-slides::objects::transform` | Moves or scales an element, to a place or by an amount |
| `google-slides::images::create` | Puts an image from a public address on a slide |
| `google-slides::shapes::create` | Puts a text box or another shape on a slide |
| `google-slides::tables::create` | Puts an empty table on a slide |
| `google-slides::text::insert` | Inserts text into a shape or table cell |
| `google-slides::text::delete` | Deletes all or part of a shape's or cell's text |
| `google-slides::text::replace` | Replaces some text everywhere, or on some slides |
| `google-slides::text::style` | Bold, italic, underline, strikethrough, font, size, colour or link on text |
| `google-slides::notes::update` | Replaces a slide's speaker notes: what stands from the first to the last word that differs is put in anew and loses its bold and links (all of it where Google fills in a slide number); the old text comes back in `before` |
| `google-slides::slides::skip` | Skips a slide when presenting, or stops skipping it |
| `google-slides::slides::background` | Fills a slide's background with a colour |
| `google-slides::objects::group`, `google-slides::objects::ungroup` | Groups elements, or ungroups them |
| `google-slides::objects::alt-text` | An element's alt text |
| `google-slides::objects::order` | Brings elements forward or to the front, or sends them back |
| `google-slides::text::bullets` | Bulleted or numbered paragraphs, or plain again |
| `google-slides::text::align` | Paragraph alignment |
| `google-slides::lines::create` | A straight, bent or curved line |
| `google-slides::videos::create` | A YouTube video |
| `google-slides::presentations::rename` | The title, which is its name in Drive (through `google-drive`); answers the one before |
| `google-slides::presentations::copy` | A copy, slides, notes and theme (through `google-drive`) |
| `google-slides::presentations::trash` | Moves it to the bin, or out of it (through `google-drive`); answers until when it can come back. Where others have it too, it is published to the web, the account may not take it out again, or Drive does not say, it is refused, naming `google-drive::files::update-any`, which asks the person |
| `google-slides::presentations::share` | Refuses with `NeedsAnotherRoute`: `google-drive::permissions::create` shares it, and asks the person |
| `google-slides::presentations::export` | Downloads it as PowerPoint or PDF, or its text (through `google-drive`); ODP fails with `NeedsAnotherRoute` until `google-drive` exports it |

```sh
pnpm --filter connect dev
pnpm --filter google-slides dev
pnpm call google-slides::presentations::read '{"presentation_id":"<id from the deck link>"}'
pnpm call google-slides::notes::update '{"presentation_id":"<id>","slide_id":"<object id>","text":"Open with the numbers."}'
```

An export says `blanked: true` when something in it was changed on the way, so it is not byte for byte what Google sent.

`google-slides::objects::transform` and `google-slides::notes::update` read the deck first and change it only at the revision they read: a deck someone changed in between is refused with `ServiceRefused` (400), and trying again reads it afresh. A transform is always sent as an absolute one worked out from the element as it is, because Google's own relative mode scales an element's position along with its size. An element inside a group is placed relative to its group: descriptions give its place on the slide, and moving it alone fails with `GroupedElement` (move the group). Notes are found through the slide's notes page; deleting text from empty notes is refused by Google, so the worker deletes only what is there, and when the insert makes the notes shape it reads back the shape's id, which Google may change.

### What runs

An edit inside a presentation runs without asking: it gives nobody access, and a person can bring back an [earlier version](https://support.google.com/docs/answer/190843), which no function here can. A presentation [published to the web](https://support.google.com/docs/answer/183965) shows an edit there by itself, which cannot be turned off. No edit looks whose presentation it is. Copying, renaming and the bin run what `google-drive` lets run; for the rest its refusal names the function that asks the person.

`google-slides::presentations::batch-update` takes a list of kinds (`src/contracts/requests.ts`) and, at any depth, the fields Google documents for them (`src/contracts/google-fields.ts`), so one Google adds is refused until somebody looked at it. Not on it: comments (`google-drive::comments::create` and `google-drive::replies::create`, on the whole file), charts from Google Sheets, which show another file's numbers, and videos from Drive. A field a function does not take is refused by its name. One that a request's `fields` names without a value, or with an empty one, goes back to Google's default, so the call says each of them in `resets`, such as `updateTextStyle.bold`; `*` names every field.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Slides is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Slides or Drive answered with an error: 404 for an unknown deck, 400 for a request it refuses or a stale revision, or a file that is not a Google Slides presentation | Read its `reason` |
| `UnexpectedAnswer` | Slides answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `NeedsAnotherRoute` | Google's API does not offer this yet; the reason names the planned route | Tell the person; do it in Google Slides meanwhile |
| `ObjectNotFound` | `google-slides::objects::transform` or `google-slides::notes::update` named a slide or element the deck does not have | Read the deck for its object ids |
| `GroupedElement` | `google-slides::objects::transform` named an element inside a group | Transform the group, its `group_id` |

A new presentation is made by `google-drive::files::create`: `presentations.create` cannot skip an organisation's [default of opening new files to everyone in it](https://knowledge.workspace.google.com/admin/drive/set-general-access-sharing-options-for-your-organization). Renaming, copying, the bin and downloading are Drive's, not the Slides API's: these functions check the file is a Google Slides presentation with `google-drive::files::get`, then call `google-drive::files::update`, `::files::copy`, `::files::download` or `::files::read`. They need the `google-drive` worker running (else `ServiceUnavailable`) and Google Drive turned on for the account (else `SignInRequired`, whose link turns it on). A change whose call to `google-drive` ended without an answer is `UnexpectedAnswer`: it may have reached Google, so look before sending it again. A download larger than connect passes on is `AnswerTooLarge`; a text export longer than 2,000,000 characters is refused.

### What Google's API does not offer

Everything a person can do in Google Slides has a function here. Where Google's Slides API has no way to do it, the function stands under the name it will keep, with the input and output it will have once its route is built, and until then fails with `NeedsAnotherRoute`, naming what is missing and the route planned for it, so an agent sees the gap instead of a silence.

| Function | Does | Planned route |
| --- | --- | --- |
| `google-slides::presentations::history` | Version history | Drive |
| `google-slides::presentations::restore-version` | Restoring an earlier version | Browser |
| `google-slides::presentations::publish` | Publishing to the web | Drive: `google-drive::revisions::update-any` does it now, and asks the person |
| `google-slides::comments::list`, `google-slides::comments::create`, `google-slides::comments::resolve` | Reading, adding, resolving comments on the deck as a whole (Drive cannot anchor one to a slide) | Drive: `google-drive::comments::list`, `google-drive::comments::create` and `google-drive::replies::create` do it now; the last two ask the person |
| `google-slides::slides::import` | Importing slides from another presentation | Browser |
| `google-slides::slides::set-layout` | Another layout for an existing slide | Browser |
| `google-slides::slides::transition` | Slide transitions | Browser |
| `google-slides::objects::animate` | Animations | Browser |
| `google-slides::presentations::set-theme` | Changing the theme | Browser |
| `google-slides::word-art::create` | Word art | Browser |
| `google-slides::images::crop` | Cropping an image | Browser |
| `google-slides::images::upload` | An image from Drive or a file | `google-drive::files::upload` takes the bytes, but Slides fetches an image from Drive only with a Drive scope on this worker's sign-in (`drive.readonly`, restricted); a public link would expose the person's file |
| `google-slides::videos::create-from-drive` | A video from Drive | The Slides API, once the worker asks for `drive.readonly` (restricted) |
| `google-slides::charts::create` | A chart from Google Sheets | The Slides API, once the worker asks for `spreadsheets.readonly` |

- **Drive:** the `google-drive` worker's revisions and comments functions, which these are to call next. Drive can list a deck's versions but not make one current again, so restoring takes the browser.
- **Browser:** iii's `browser` worker driving Google's own Slides editor, behind the same function, so a caller cannot tell the difference. It needs the Google account signed in in the browser worker's profile, which a person does once on the machine the browser worker runs on; nothing here signs in.
- **Scope:** another scope makes every connected account sign in again, so it waits until someone wants these.

All are planned; none is built. Presenting a deck is the only thing left out: a slideshow plays on a person's own screen, and there is nothing beyond the slides and their thumbnails for an agent to do or show.

Other limits: a presentation id belongs to one account, so each function acts in the one named; and `google-slides::pages::thumbnail` fetches the image from Google's image host itself and answers its bytes: Google's link to it opens the slide, as the account that asked, for anyone holding it for 30 minutes, so the link leaves the worker nowhere. That host is not the Slides API's, and it needs no credential, so the fetch does not go through connect.

## Permissions

The reading functions show what is in a person's decks, so none is open to agents without approval until a rule decides what an agent may read unattended. The writes [run without asking](#what-runs); whether an agent's call of one waits for the person is up to the deployment's gate and its mode. The worker's own on-config-change function re-reads the settings when the configuration worker reports a change; agents may not call it.
