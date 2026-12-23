---
name: trello
description: >-
  Reads and changes a person's Trello: boards, who is on them, lists, cards, checklists, comments, labels, attachments, a search and their notifications. Use it when a person asks what is on a Trello board or a card, wants something there added, ticked, moved, archived or deleted, or wants someone invited.
---

# trello

This worker turns Trello into functions. Each one acts as one Trello account that a person connected by signing in through `connect`; the worker itself holds no token. A person can connect several accounts and give each a name, such as `personal` and `work`. Every function takes that name as `account`, and uses the default account when it is left out.

It needs `connect` running on the same engine, with Trello's OAuth app set up there, and at least one connected Trello account.

## When to Use

- A person asks what is on a board: `trello::boards::list` to find the board, `trello::lists::list` for its columns, `trello::cards::list` with `board_id` for its cards, then match each card's `idList` to a list's name.
- A person asks about one column: `trello::cards::list` with `list_id`.
- A person wants a card added: find the list with `trello::lists::list`, then `trello::cards::create`.
- A person wants a card moved, renamed, given a date or archived: `trello::cards::update`. Moving is a new `list_id`; archiving is `closed: true`.
- A person wants to say something on a card: `trello::comments::create`.
- A person asks for a card and names no board: `trello::search::find`.
- A person wants a checklist made or ticked: `trello::checklists::list` gives the items' ids and words.
- A person asks what is new for them: `trello::notifications::list`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can sign in.

## Boundaries

- What deletes cannot be undone: a card, board, checklist, item, comment, label or attachment. Offer archiving a card or board first. Trello cannot delete a list; archive it.
- Every write but `trello::cards::create`, `trello::cards::update` and `trello::comments::create` asks the person about exactly that call, and fails with `NeedsPersonApproval` otherwise. It takes what the thing is called now and where it is, which the person reads: `board_name` and `card_name` always, `name_now`, a label's `color_now`, and `author`, `starts_with` and `more_characters` of a comment as `trello::comments::list` gives them. `NotWhatWasApproved` says why they did not hold; read the thing again.
- `trello::boards::update` with `closed: false` or a Workspace fails with `GuestsAffected` when guests of the board could cost the Workspace money or lose the board: the person does that in Trello.
- `NotAsAsked` means the change was sent and Trello's answer does not show it: look before sending it again, and with `made: true` never make it again, since it exists with that `id`. `trello::board-members::invite` answers `sent: true` once the invitation is out, also when `listed` is null: never send it twice.
- `trello::cards::copy`, and `trello::lists::update` when it moves a list to another board, take who sees that board: `to_public_board` when `prefs.permissionLevel` of `trello::boards::list` is `public`, `to_workspace_board` when it is `org`, both false when only its members do. A copy also takes `to_another_board`.
- `trello::boards::delete`, `trello::board-members::invite`, `trello::board-members::remove`, `trello::workspaces::list` and naming a Workspace fail with `SignInRequired` for an account connected before those rights were asked for: its link gives them.
- It attaches links, not files, and knows nothing of custom fields, reactions or stickers.
- Labels and members are given by id. On `trello::cards::update` they replace what the card had: read the card first and send the full list.
- Writes act in the person's name where everyone on the board sees them. The three that do not ask by themselves are seen there too.
- Jira and Confluence are not here: Trello signs in on its own, with its own account.

## Functions

- `trello::members::get` — who the connected account is, or another member by id or username.
- `trello::boards::list` — the account's boards, open unless asked for archived, all or starred.
- `trello::lists::list` — a board's lists in board order.
- `trello::cards::list` — the cards of a board (open, archived or all) or of one list.
- `trello::cards::get` — one card by id or short link.
- `trello::cards::create` — a new card in a list.
- `trello::cards::update` — change, move or archive a card; fields left out stay.
- `trello::cards::copy` — copy a card into a list; asks the person.
- `trello::cards::delete` — remove a card for good; asks the person.
- `trello::comments::list` and `trello::comments::create` — a card's comments, and adding one.
- `trello::comments::update` and `trello::comments::delete` — reword one of the person's comments, or remove one for good; asks the person.
- `trello::checklists::list` — a card's checklists, their items and which are ticked.
- `trello::checklists::create` and `trello::checklists::delete` — add an empty checklist, or remove one for good; asks the person.
- `trello::check-items::create`, `trello::check-items::update` and `trello::check-items::delete` — add an item, tick, reword or move it, or remove it for good; asks the person.
- `trello::attachments::list`, `trello::attachments::create` and `trello::attachments::delete` — a card's files and links; attaching a link, or removing one for good, asks the person.
- `trello::lists::create` and `trello::lists::update` — add a list, or rename, archive or move one; asks the person.
- `trello::labels::list` — a board's labels: the ids `label_ids` takes.
- `trello::labels::create`, `trello::labels::update` and `trello::labels::delete` — make a label, change it, or remove it for good; asks the person.
- `trello::boards::create`, `trello::boards::update` and `trello::boards::delete` — make a board, change or archive it, or remove it for good; asks the person.
- `trello::board-members::list` — who is on a board, and as what.
- `trello::board-members::invite` and `trello::board-members::remove` — bring someone onto a board, or take them off, by username; an invitation also by email; asks the person.
- `trello::workspaces::list` — the account's Workspaces, where a board can go.
- `trello::search::find` — cards and boards by words or Trello's search operators.
- `trello::notifications::list` — what Trello told the account about; marks nothing as read.
