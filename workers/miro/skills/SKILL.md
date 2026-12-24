---
name: miro
description: >-
  Reads a person's Miro boards and what is on them, and puts sticky notes or text on a board, for any of their connected Miro accounts. Use it when a person asks what is on a Miro board, wants to find a board, or wants a note added to one.
---

# miro

This worker turns Miro into functions. Each one acts as one Miro account that a person connected by signing in through `connect`; the worker itself holds no token. An account reaches the boards of the one Miro team it was given for. A person can connect several accounts and give each a name, such as `work`. Every function takes that name as `account`, and uses the default account when it is left out.

It needs `connect` running on the same engine and at least one connected Miro account.

## When to Use

- A person asks what is on a board, or to summarise one: `miro::boards::read`, which returns the board as text, frame by frame.
- A person names a board but not its link: find it with `miro::boards::list` and a `query`.
- A person gives a board's link: the id is the part after `/board/`, such as `uXjVOD6Lu8c=`.
- A person wants one kind of item, such as every sticky note: `miro::items::list` with `type`.
- A person asks to put a note or a line of text on a board: `miro::sticky-notes::create` or `miro::texts::create`, with the board's name from `miro::boards::get`; the person approves each. Without `x` and `y` it lands at the board's centre; with `frame_id` it lands in that frame, whose title (`text` of `miro::items::get`) goes along as `frame_title`.
- A function fails with `AccountNotFound` or `SignInRequired`: both carry a `sign_in_url`. Give that link to the person; nothing else fixes it.
- A create fails with `UnexpectedAnswer` or times out: read the board before sending it again, because the note may be there.

## Boundaries

- It cannot connect an account. That is a person signing in through the link `connect::accounts::sign-in` returns.
- It sees only boards of the team the account was connected for.
- It does not change or delete anything on a board, draw shapes, connectors or cards, upload images, or share boards.
- `miro::boards::read` stops at `max_items` (1000 unless given) and says so with `truncated`. It reads no connectors.
- An item's `text` is plain text; Miro's formatting is dropped.
- Lists come in pages: `miro::boards::list` with `next_offset` passed back as `offset`, `miro::items::list` with `next_cursor` passed back as `cursor`, until they are null.

## Functions

- `miro::boards::list` — the boards the account can see, the last opened first (with `team_id`, the last changed), optionally matching `query` in names and descriptions.
- `miro::boards::get` — one board's name, description, owner, team and link.
- `miro::boards::read` — everything on a board as Markdown text, with the items behind it.
- `miro::items::list` — one page of a board's items, optionally of one type.
- `miro::items::get` — one item by id.
- `miro::sticky-notes::create` — put a sticky note on a board, optionally coloured, placed or in a frame.
- `miro::texts::create` — put a piece of text on a board.
