---
name: trello
description: >-
  Reads and changes a person's Trello boards: their boards, a board's lists and cards, one card, and creating, moving, archiving or commenting on cards. Use it when a person asks what is on a Trello board, or wants a card added or changed.
---

# trello

This worker turns Trello into functions. Each one acts as one Trello account that a person connected by signing in through `signalbox-connect`; the worker itself holds no token. A person can connect several accounts and give each a name, such as `personal` and `work`. Every function takes that name as `account`, and uses the default account when it is left out.

It needs `signalbox-connect` running on the same engine, with Trello's OAuth app set up there, and at least one connected Trello account.

## When to Use

- A person asks what is on a board: `trello::boards::list` to find the board, `trello::lists::list` for its columns, `trello::cards::list` with `board_id` for its cards, then match each card's `idList` to a list's name.
- A person asks about one column: `trello::cards::list` with `list_id`.
- A person wants a card added: find the list with `trello::lists::list`, then `trello::cards::create`.
- A person wants a card moved, renamed, given a date or archived: `trello::cards::update`. Moving is a new `list_id`; archiving is `closed: true`.
- A person wants to say something on a card: `trello::comments::create`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can sign in.

## Boundaries

- It does not delete cards, boards or lists, and it does not create boards or lists.
- It does not read comments, checklists, attachments or custom fields; a card's `desc` is its description only.
- Labels and members are given by id. On `trello::cards::update` they replace what the card had: read the card first and send the full list.
- Writes act in the person's name where everyone on the board sees them, and need approval.
- Jira and Confluence are not here: Trello signs in on its own, with its own account.

## Functions

- `trello::members::get` — who the connected account is, or another member by id or username.
- `trello::boards::list` — the account's boards, open unless asked for archived, all or starred.
- `trello::lists::list` — a board's lists in board order.
- `trello::cards::list` — the cards of a board (open, archived or all) or of one list.
- `trello::cards::get` — one card by id or short link.
- `trello::cards::create` — a new card in a list.
- `trello::cards::update` — change, move or archive a card; fields left out stay.
- `trello::comments::create` — a comment on a card.
