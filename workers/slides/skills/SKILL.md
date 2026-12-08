---
name: slides
description: >-
  Reads and edits a person's Google Slides presentations: describes a deck and its text, renders a slide, and adds, moves, fills, styles and deletes slides, shapes, images, tables and speaker notes. Use it when a person asks what a deck says, wants a deck made or changed, or an automation keeps slides up to date.
---

# slides

This worker reads and changes Google Slides. Each function acts in one Google account that a person connected by signing in through `signalbox-connect`; the worker itself holds no token. A person can connect several Google accounts and give each a name, such as `personal` and `work`. Every function takes that name as `account`, and uses the default account when it is left out.

Every change is one Google batchUpdate, applied whole or not at all, and answers the deck's `revision_id` afterwards. Elements are named by object ids, which `slides::presentations::get` and `slides::presentations::read` give; positions and sizes are in points, 72 to an inch. It needs `signalbox-connect` running on the same engine and a Google account with Slides turned on.

## When to Use

- A person asks what a deck says: `slides::presentations::read` for every slide's text and notes.
- A deck is to be changed: `slides::presentations::get` first for the slide and element ids, layouts and positions, then the function for the change.
- A placeholder text is to be filled across a deck, such as `{{customer}}`: `slides::text::replace`.
- A person wants to see a slide: `slides::pages::thumbnail` and give them the link.
- A change none of the functions make, such as a shape's fill or a paragraph's alignment: `slides::presentations::batch-update` with Google's own requests.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries. If the reason says Slides is not turned on, the link turns it on.

## Boundaries

- It acts in one account at a time: a presentation id belongs to one account.
- A long deck is described up to a set number of slides (50 unless changed); `slides_truncated` says so, and `slides::pages::get` reads the rest one at a time.
- Images come from a public https address, PNG, JPEG or GIF under 50 MB. It cannot insert a private Drive file or uploaded bytes.
- A thumbnail is a link, valid 30 minutes, that shows the slide to anyone holding it. Give it only to the person who asked.
- To read a deck as one plain text, `drive::files::read` also works. Comments and sharing are Drive's.
- A 400 `ServiceRefused` after a read-then-change (`slides::notes::update`, `slides::objects::transform`) means someone changed the deck in between: call again.
- An element inside a group moves with its group: `slides::objects::transform` on it fails with `GroupedElement`; transform the group instead.

## Functions

- `slides::presentations::get` — the deck's title, size, layouts and each slide's elements with kind, position, size and the start of their text.
- `slides::presentations::read` — every slide's text in order, with the object id of each shape or table cell, and its speaker notes.
- `slides::pages::get` — one slide, layout or master, described the same way.
- `slides::pages::thumbnail` — a link to a PNG of a slide.
- `slides::presentations::create` — a new deck with one slide.
- `slides::presentations::batch-update` — Google's own batchUpdate requests, for what the other functions do not do.
- `slides::slides::create`, `slides::slides::move` — add a slide on a layout; move slides to a position.
- `slides::objects::delete`, `slides::objects::duplicate`, `slides::objects::transform` — delete, copy, or move and scale a slide or element.
- `slides::images::create`, `slides::shapes::create`, `slides::tables::create` — put an image, a text box or shape, or an empty table on a slide.
- `slides::text::insert`, `slides::text::delete`, `slides::text::style` — change the text of one shape or table cell.
- `slides::text::replace` — replace some text everywhere in the deck, or on some slides.
- `slides::notes::update` — replace a slide's speaker notes.
