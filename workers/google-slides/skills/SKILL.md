---
name: google-slides
description: >-
  Reads and edits a person's Google Slides presentations: describes a deck and its text, renders a slide, and adds, moves, fills, styles and deletes slides, shapes, images, tables and speaker notes. Use it when a person asks what a deck says, wants a deck made or changed, or an automation keeps slides up to date.
---

# google-slides

This worker reads and changes Google Slides. Each function acts in one Google account that a person connected by signing in through `connect`; the worker itself holds no token. A person can connect several Google accounts and give each a name, such as `personal` and `work`. Every function takes that name as `account`, and uses the default account when it is left out.

Every change is one Google batchUpdate, applied whole or not at all, and answers the deck's `revision_id` afterwards. Elements are named by object ids, which `google-slides::presentations::get` and `google-slides::presentations::read` give; positions and sizes are in points, 72 to an inch. It needs `connect` running on the same engine and a Google account with Slides turned on.

## When to Use

- A person asks what a deck says: `google-slides::presentations::read` for every slide's text and notes.
- A deck is to be changed: `google-slides::presentations::get` first for the slide and element ids, layouts and positions, then the function for the change.
- A placeholder text is to be filled across a deck, such as `{{customer}}`: `google-slides::text::replace`.
- A person wants to see a slide: `google-slides::pages::thumbnail`, and show them the PNG it answers.
- A change none of the functions make, such as a shape's fill or a paragraph's alignment: `google-slides::presentations::batch-update` with Google's own requests; comments, charts from Google Sheets and videos from Drive are refused there.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries. If the reason says Slides is not turned on, the link turns it on.

## Boundaries

- It acts in one account at a time: a presentation id belongs to one account.
- A long deck is described up to a set number of slides (50 unless changed); `slides_truncated` says so, and `google-slides::pages::get` reads the rest one at a time.
- Images come from a public https address, PNG, JPEG or GIF under 50 MB. A private Drive file or uploaded bytes waits for another route (`google-slides::images::upload`).
- To read a deck as one plain text, `google-drive::files::read` also works. Creating, renaming, copying, the bin and downloads go through the `google-drive` worker. Sharing, publishing and comments are google-drive's: `google-drive::permissions::create`, `google-drive::revisions::update-any`, `google-drive::comments::create` and `google-drive::replies::create`, each asking the person; the functions here refuse and name them.
- An edit can be taken back by a person in the version history, not by a function here. A presentation published to the web shows it there by itself.
- A 400 `ServiceRefused` after a read-then-change (`google-slides::notes::update`, `google-slides::objects::transform`) means someone changed the deck in between: call again.
- A function fails with `NeedsAnotherRoute`: that cannot be done yet; its reason names the route planned for it. Tell the person, and that they can do it in Google Slides for now.
- An element inside a group moves with its group: `google-slides::objects::transform` on it fails with `GroupedElement`; transform the group instead.
- While people are asked to approve the file (`google-drive::approvals::list`), an edit takes back the approvals already given, unless the request was started otherwise. Tell the person before editing such a presentation.
- `blanked: true` on a PowerPoint or PDF export: something in it was changed on the way, so it is not byte for byte Google's. Tell the person, and never upload it in place of the original.

## Functions

- `google-slides::presentations::get` — the deck's title, size, layouts and each slide's elements with kind, position, size and the start of their text.
- `google-slides::presentations::read` — every slide's text in order, with the object id of each shape or table cell, and its speaker notes.
- `google-slides::pages::get` — one slide, layout or master, described the same way.
- `google-slides::pages::thumbnail` — a PNG of a slide, as base64.
- `google-slides::presentations::create` — a new deck with one slide, which only the account can open.
- `google-slides::presentations::rename`, `google-slides::presentations::copy`, `google-slides::presentations::trash`, `google-slides::presentations::export`, `google-slides::presentations::share` — the deck as a file in Drive, through the `google-drive` worker (sharing refuses and names `google-drive::permissions::create`, which asks the person): title, copy, bin, and downloading as PowerPoint, PDF or text.
- `google-slides::presentations::batch-update` — Google's own batchUpdate requests, for what the other functions do not do. Name in `fields` only what changes (`*` is every field); one without a value is reset, which `resets` has to say (`["updateTextStyle.bold"]`).
- `google-slides::slides::create`, `google-slides::slides::move` — add a slide on a layout; move slides to a position.
- `google-slides::objects::delete`, `google-slides::objects::duplicate`, `google-slides::objects::transform` — delete, copy, or move and scale a slide or element.
- `google-slides::images::create`, `google-slides::shapes::create`, `google-slides::tables::create` — put an image, a text box or shape, or an empty table on a slide.
- `google-slides::text::insert`, `google-slides::text::delete`, `google-slides::text::style` — change the text of one shape or table cell.
- `google-slides::text::replace` — replace some text everywhere in the deck, or on some slides.
- `google-slides::notes::update` — replace a slide's speaker notes.
- `google-slides::slides::skip`, `google-slides::slides::background` — skip a slide when presenting; fill its background.
- `google-slides::objects::group`, `google-slides::objects::ungroup`, `google-slides::objects::alt-text`, `google-slides::objects::order` — group and ungroup elements, give them alt text, change their stacking order.
- `google-slides::text::bullets`, `google-slides::text::align` — bulleted or numbered paragraphs; alignment.
- `google-slides::lines::create`, `google-slides::videos::create` — a line; a YouTube video.
- Waiting for another route, each failing with `NeedsAnotherRoute` until it is built: `google-slides::presentations::history`, `google-slides::presentations::publish`, `google-slides::comments::list`, `google-slides::comments::create`, `google-slides::comments::resolve` (google-drive's revisions and comments); `google-slides::presentations::restore-version`, `google-slides::slides::import`, `google-slides::slides::set-layout`, `google-slides::slides::transition`, `google-slides::objects::animate`, `google-slides::presentations::set-theme`, `google-slides::word-art::create`, `google-slides::images::crop` (a browser on Google's own editor); `google-slides::images::upload`, `google-slides::videos::create-from-drive`, `google-slides::charts::create` (another scope).
