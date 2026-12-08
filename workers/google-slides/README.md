# google-slides

A person's Google Slides as functions on the engine: describe and read a presentation, render a slide, and make, move, fill, style and delete slides, shapes, images and tables, for any Google account connected through [`signalbox-connect`](../connect).

Slides is a service of the Google suite. One Google sign-in serves Slides, [Gmail](../gmail), [Drive](../drive) and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token.

**iii's stock workers.** None is a layer for this: iii's `document` worker turns Office files (a `.pptx`) into Markdown and edits nothing, and has no seam for another backend, so everything here is this worker's own. A deck as plain text is also `google-drive::files::read`. Once connect carries bytes, a `.pptx` in Drive can go to `document::to-markdown`.

## Connect an account

Whoever runs the engine sets up one Google OAuth app once (connect's README, "Setting up a suite that needs an OAuth app") and turns on the **Google Slides API** in its Cloud project. After that, a person opens `<public_url>/connect`, ticks Google Slides under **Google**, presses **Connect Google** and agrees at Google. An account that already has another Google service shows **Turn on Google Slides** instead.

```sh
pnpm call connect::accounts::sign-in '{"service":"google-slides","account":"work"}'   # the link to open
```

The worker asks for one scope besides who signed in: `https://www.googleapis.com/auth/presentations`, to see, edit, create and delete every presentation the person can open. `presentations.readonly` would not cover the changes; `drive.file` would reach only decks this app made or a person picked. Images are fetched by Google from a public address, which needs no Drive scope.

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it. Every change is one `presentations.batchUpdate`, applied whole or not at all, and answers the presentation's `revision_id` after it.

| Function | Does |
| --- | --- |
| `google-slides::presentations::get` | Title, page size, layouts, and each slide's elements: kind, position and size in points, the start of their text |
| `google-slides::presentations::read` | Every slide's text in order with object ids, table cells, and speaker notes |
| `google-slides::pages::get` | One slide, layout or master, described as above |
| `google-slides::pages::thumbnail` | A link to a PNG of a slide, valid 30 minutes |
| `google-slides::presentations::create` | A new presentation with one slide |
| `google-slides::presentations::batch-update` | Google's own batchUpdate requests, for anything the functions below do not do |
| `google-slides::google-slides::create` | Adds a slide, on a predefined layout or one of the deck's |
| `google-slides::google-slides::move` | Moves slides to a position, keeping their order |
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
| `google-slides::notes::update` | Replaces a slide's speaker notes |

```sh
pnpm --filter signalbox-connect dev
pnpm --filter google-slides dev
pnpm call google-slides::presentations::read '{"presentation_id":"<id from the deck link>"}'
pnpm call google-slides::notes::update '{"presentation_id":"<id>","slide_id":"<object id>","text":"Open with the numbers."}'
```

`google-slides::objects::transform` and `google-slides::notes::update` read the deck first and change it only at the revision they read: a deck someone changed in between is refused with `ServiceRefused` (400), and trying again reads it afresh. A transform is always sent as an absolute one worked out from the element as it is, because Google's own relative mode scales an element's position along with its size. An element inside a group is placed relative to its group: descriptions give its place on the slide, and moving it alone fails with `GroupedElement` (move the group). Notes are found through the slide's notes page; deleting text from empty notes is refused by Google, so the worker deletes only what is there, and when the insert makes the notes shape it reads back the shape's id, which Google may change.

## Settings

Changed in iii while the worker runs (the package README of `iii-effect`, "Settings").

| Setting | Default | For |
| --- | --- | --- |
| `slideLimit` | 50 | Most slides `google-slides::presentations::get` describes; the rest are counted, and read one at a time with `google-slides::pages::get` |
| `elementTextLimit` | 200 | Most characters of each element's text in a description |
| `textLimit` | 100,000 | Most characters `google-slides::presentations::read` answers, notes included |

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Slides is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Slides answered with an error: 404 for an unknown deck, 400 for a request it refuses or a stale revision | Read its `reason` |
| `UnexpectedAnswer` | Slides answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `ObjectNotFound` | `google-slides::objects::transform` or `google-slides::notes::update` named a slide or element the deck does not have | Read the deck for its object ids |
| `GroupedElement` | `google-slides::objects::transform` named an element inside a group | Transform the group, its `group_id` |

## Not here, and why

- **Every account at once.** A presentation id belongs to one account, so each function acts in the one named.
- **Images from Drive or from bytes.** Google fetches an image from a public address; a private Drive file would need a Drive scope, and uploading bytes needs connect to carry them.
- **The thumbnail itself.** Connect answers JSON or text, never bytes, so the function answers Google's link to the image rather than the PNG.
- **Comments and revision history** are Drive's, not the Slides API's.

## Permissions

Every function needs approval: the reading ones show what is in a person's decks (and a thumbnail link lets anyone holding it see the slide), and the rest change them in the person's name. The worker's own on-config-change function re-reads the settings when the configuration worker reports a change; agents may not call it.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Slides in the Google suite: its address and scope |
| `src/settings.ts` | What a person can change while it runs |
| `src/contracts.ts`, `src/contracts/` | The functions' contracts, the shape of a page and element |
| `src/google.ts` | The parts of Google's answers the worker reads |
| `src/describe.ts` | Google's pages as the worker describes them |
| `src/api.ts` | The requests to Slides: reading a deck, and one batchUpdate for every change |
| `src/reading.ts`, `src/editing.ts`, `src/text.ts` | The handlers |
| `tests/` | The handlers against a stand-in for connect and a fake of Slides |
| `live/` | The fake of Slides, for a proof on a local engine with `packages/google-suite/live/stand-in.ts` |
