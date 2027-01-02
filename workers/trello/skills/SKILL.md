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
- A person wants a card moved, renamed, given a date or archived: `trello::cards::update`. Moving is a new `list_id`, on another board through `trello::cards::move`; archiving is `closed: true`.
- A person wants to say something on a card: `trello::comments::create`.
- A person asks for a card and names no board: `trello::search::find`.
- A person wants a checklist made or ticked: `trello::checklists::list` gives the items' ids and words.
- A person asks what is new for them: `trello::notifications::list`.
- A change fails with `ServiceUnavailable`, `UnexpectedAnswer`, or a `ServiceRefused` whose reason says that nobody can tell (a server error), or times out: look whether it happened before making it again.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can sign in.

## Boundaries

A full page of search results, comments or notifications may have more. Pass `next_page` as `page` when present. `more` stays true on a full last allowed page. In search it refers to cards, and `boards_more` covers boards separately. For cards, pass `next_cursor` as `cursor` with the same board or list and filter. Each page holds up to `limit` cards (default 50, maximum 100), fewer for long descriptions. If `more` is still true with no cursor, Trello did not return an older window. Changes in board order between calls can shift a page.

- What deletes cannot be undone: a card, board, checklist, item, comment, label or attachment. Offer archiving a card or board first. Trello cannot delete a list; archive it.
- The functions marked "asks the person" fail with `NeedsPersonApproval` until the person approves exactly that call. They take what the thing is called now and where it is, which the person reads: `board_name` and `card_name`, `name_now`, a label's `color_now`, and `author`, `starts_with` and `more_characters` of a comment as `trello::comments::list` gives them. `NotWhatWasApproved` says why they did not hold; read the thing again. The rest run without asking.
- `AsksFirst` means nothing was changed because it tells someone, changes who sees something, or takes a board away from others: call the one in `function_id`, which asks the person.
- `trello::boards::reopen` and `trello::boards::move` fail with `GuestsAffected` when guests of the board could cost the Workspace money or lose the board: the person does that in Trello.
- `NotAsAsked` means the change was sent and Trello's answer does not show it: look before sending it again, and with `made: true` never make it again, since it exists with that `id`. `trello::board-members::invite` answers `sent: true` once the invitation is out, also when `listed` is null: never send it twice.
- `trello::cards::copy`, `trello::cards::move`, `trello::lists::move`, `trello::comments::create` and `trello::attachments::create` take who sees the board it goes to: `to_public_board` when `prefs.permissionLevel` of `trello::boards::list` is `public`, `to_workspace_board` when it is `org`, both false when only its members do. `trello::boards::archive-shared`, `trello::boards::set-visibility` and `trello::boards::move` take that level itself as `visibility_now`. A copy also takes `to_another_board`.
- Taking people off is said by name: `taken_off` of `trello::cards::set-members` is everyone on the card and not among `usernames`, and `username_now` of `trello::check-items::update-telling` is who has the item.
- An update that replaces a text, date, color, a card's labels or list hands the old one back as `before`: give it back to undo it, and read the thing first when it matters, since a lost answer loses it. With `not_as_asked` beside it, Trello's answer did not show those as asked: look before trying again.
- `trello::boards::delete`, `trello::board-members::invite`, `trello::board-members::remove`, `trello::boards::move`, `trello::boards::reopen` and `trello::boards::set-visibility` in a Workspace and `trello::workspaces::list` fail with `SignInRequired` for an account connected before those rights were asked for: its link gives them.
- It attaches links, not files, and knows nothing of custom fields, reactions or stickers.
- `label_ids` and the `usernames` of `trello::cards::set-members` replace what the card had: read the card first and give all of them.
- An item of a checklist that says `@name` tells that person, so `trello::check-items::update-telling` writes it.
- A write refuses a call with a field it does not take ("it takes no field …") and changes nothing: correct the name and call again.
- Writes act in the person's name where everyone on the board sees them.
- Jira and Confluence are not here: Trello signs in on its own, with its own account.

## Functions

- `trello::members::get` — who the connected account is, or another member by id or username.
- `trello::boards::list` — the account's boards, open unless asked for archived, all or starred.
- `trello::lists::list` — a board's lists in board order.
- `trello::cards::list` — the cards of a board (open, archived or all) or of one list.
- `trello::cards::get` — one card by id or short link.
- `trello::cards::create` — a new card in a list, with nobody on it.
- `trello::cards::update` — change or archive a card, or move it within its board; fields left out stay.
- `trello::cards::move` — take a card to a list of another board; asks the person.
- `trello::cards::set-members` — say who is on a card; asks the person.
- `trello::cards::copy` — copy a card into a list; asks the person.
- `trello::cards::delete` — remove a card for good; asks the person.
- `trello::comments::list` — a card's comments.
- `trello::comments::create` — add one; asks the person.
- `trello::comments::update` and `trello::comments::delete` — reword one of the person's comments, or remove one for good; asks the person.
- `trello::checklists::list` — a card's checklists, their items and which are ticked.
- `trello::checklists::create` — add an empty checklist.
- `trello::checklists::delete` — remove one for good; asks the person.
- `trello::check-items::create` and `trello::check-items::update` — add an item, or tick, reword, date or move it.
- `trello::check-items::update-telling` — assign an item, or mention someone in it; asks the person.
- `trello::check-items::delete` — remove an item for good; asks the person.
- `trello::attachments::list` — a card's files and links.
- `trello::attachments::create-on-own-board` — attach a link on a private board nobody but the person can see.
- `trello::attachments::create` and `trello::attachments::delete` — attach a link on any other, or remove one for good; asks the person.
- `trello::lists::create` and `trello::lists::update` — add a list, or rename, archive or place one.
- `trello::lists::move` — take a list to another board; asks the person.
- `trello::labels::list` — a board's labels: the ids `label_ids` takes.
- `trello::labels::create` and `trello::labels::update` — make a label, or change it.
- `trello::labels::delete` — remove a label for good; asks the person.
- `trello::boards::create` and `trello::boards::update` — make a private board, or rename or describe one, or archive or bring back one nobody but the person sees.
- `trello::boards::archive-shared` — archive a board others are on or can see; asks the person.
- `trello::boards::reopen`, `trello::boards::set-visibility` and `trello::boards::move` — bring back a board others are on or can see, set who sees one, or take it to another Workspace; asks the person.
- `trello::boards::delete` — remove a board for good; asks the person.
- `trello::board-members::list` — who is on a board, and as what.
- `trello::board-members::invite` and `trello::board-members::remove` — bring someone onto a board, or take them off, by username; an invitation also by email; asks the person.
- `trello::workspaces::list` — the account's Workspaces, where a board can go.
- `trello::search::find` — cards and boards by words or Trello's search operators.
- `trello::notifications::list` — what Trello told the account about; marks nothing as read.
- `trello::on-card-changed` — event: something was done to a card on one of the account's boards.

- `trello::cards::watch` — follow one card until marked done or gone.
- `trello::cards::unwatch` — stop following it.
- `trello::cards::watch-status` — read its state and any untold changes.
- `trello::cards::on-event` — the final event of a card watch.
- `trello::cards::watch-look` — the worker checks watched cards itself.

## Observing events

For “tell me when this card is done”, observe `trello::cards::on-event` filtered on a fresh `input.watch_id` first. Call `trello::cards::watch` with that id, `thing: { card_id, account }` and `expires_at`. Remove the observer if it fails or is already completed. Reattach after a gap, then check `trello::cards::watch-status` for `untold` items and act once per `event_id`. Only `done` means marked complete. A missing card gives `gone`.

When something should happen as a card changes, observe `trello::on-card-changed` rather than polling a board: `worker.observe({ function_id: "trello::on-card-changed", filters: { "input.kind": { $eq: "moved" }, "input.list_id": { $eq: "<list id>" } }, capture: ["input"] }, "desk::on-ready")`. It is called once per thing anybody does to a card on an open board the account is a member of, usually within a minute, with `account`, `board_id`, `card_id`, `at`, `event_id` and `kind`: `created`, `moved` (to another list, or here from another board), `left` (to another board), `commented` (with `comment_id`), `done`, `archived`, `restored`, `deleted` or `changed`; one update that does several things is the first of `archived` or `restored`, `done`, `moved`, `changed`, so a card moved and marked complete at once is `done`. `list_id` is the list it is in after, and `by_account` is true when it was done as this account; either is missing when Trello does not say. It never holds a name, a text or a person: read the card with `trello::cards::get` (`card_id` as `id`, with `account`). Labels, custom fields, votes, reworded comments, comments copied along with a card and new checklist items are not reported. One can come twice: act once per `event_id`. A subscriber that was away while others observed misses what they got.
