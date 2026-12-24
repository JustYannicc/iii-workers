# trello

Trello's boards, lists, cards and what is on them as functions on the engine, for any Trello account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

The worker holds no token and has no settings. It tells connect how Trello signs people in and where its API is, and sends every request through `connect::request`, which adds the account's token.

## Install

```sh
iii call compose::add worker=trello worker=connect
```

## Quickstart

With an account connected (below):

```sh
iii call trello::boards::list
# { "boards": [ { "id": "…", "name": "…", "closed": false, "url": "https://trello.com/b/…", … } ] }

iii call trello::cards::list board_id=…
# { "cards": [ { "id": "…", "name": "…", "idList": "…", "due": null, "labels": [ … ], … } ] }
```

## Configuration

No settings: Trello accounts are connected through `connect`, with an OAuth app set up once.

### Set up the OAuth app, once

Atlassian lets no app register itself, so whoever runs the engine sets one up:

1. At `https://trello.com/apps/admin`, open an app (or create one), and its **OAuth 2.0** tab. Make the client **confidential**, add `<public_url>/connect/callback` as a callback URL (`connect::clients::list` shows the exact address), and tick every scope for boards, workspaces and members, read and write: `read:member:trello`, `write:member:trello`, `read:board:trello`, `write:board:trello`, `write:board:membership:trello`, `read:organization:trello`, `write:organization:trello` and `write:organization:membership:trello`. Trello refuses a sign-in that asks for one the app has not ticked. Save. An account connected before a scope was added keeps the rights it had until it signs in again.
2. Give connect the app on the Connections page in iii's console: **Set up the app**, with the client ID and its secret, pasted; the console keeps the secret in the secret store with connect as its only reader (`connect::clients::set` is the page's alone).

An app that is a Power-Up gets workspace-restricted tokens: a person who wants boards of several Workspaces signs in once per Workspace. A client of an app that is not a Power-Up has no such limit.

### Connect an account

With connect and this worker running, open the Connections page in iii's console and press **Connect Trello**. Trello asks for consent; the person comes back connected. An agent can hand over the same thing as a link with `connect::accounts::sign-in` `{"service":"trello","account":"work"}`.

## How Trello signs in

Trello's OAuth 2.0 runs on Atlassian's authorization server (`auth.atlassian.com`, authorization code with PKCE), but with a client and scopes of its own. So Trello is a service by itself, not part of an Atlassian suite: a Trello sign-in cannot cover Jira or Confluence, and theirs cannot cover Trello. Access tokens last an hour; each renewal hands out a new refresh token and spends the old one, and an unused refresh token expires after 90 days.

Trello also has older ways in, which this worker does not use: an API key with a user token from `trello.com/1/authorize`, and OAuth 1.0. Connect carries neither; OAuth 2.0 is the newest of the three.

## Functions

Every function takes `account`, the name of a connected Trello account, and uses the default account without it. Ids are Trello's own; a board or card also takes its short link, the code in its address.

A change that tells someone, changes who can see something, or takes something away for good, or a whole board away from others, is a send (`onBehalf: "sends"`, marked **asks** below): it runs only after the person approves exactly that call in approval-gate ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)), and otherwise fails with `NeedsPersonApproval` and changes nothing. An id says nothing to a person, and many things on Trello are called the same ("To do", "Checklist"), so each of those calls also carries what the thing is called now and where it is: `board_name`, `card_name`, `name_now`, a label's `color_now`, who sees the board something goes to (`to_public_board`, `to_workspace_board`, or `visibility_now` for the board itself), who is taken off a card or loses an item (`taken_off`, `username_now`), and for a comment its `author`, `starts_with` and `more_characters`, as `trello::comments::list` gives them. The person reads them, and the worker checks every one against Trello before it changes anything. Put these functions in approval-gate's `always_ask`. The gate shows 256 characters of a line, so long texts are shortened there; who gets in, is taken off, is given something or is mentioned is never shortened, and a call whose people do not fit is refused. The gate may ask the person about it first, so its line then says that it will be refused. An @ before a name counts as a mention wherever it stands, its wide form too, except in an email address.

Every other write can be taken back and runs without asking, though others on the board may notice it. An update that replaces a text (of a board, list, card, item, label or comment), a label's color, an item's date, or a card's date, labels or list hands the old one back as `before`: give it back to undo the change. Should Trello's answer show something else than was asked, it says so beside it, as `not_as_asked`, so the old words are never lost. An answer that is lost loses them too, so read the thing first when they matter. Where the same change is sometimes one and sometimes the other there are two functions: the one that runs looks first, and fails with `AsksFirst`, naming the one that asks, before anything is changed. What Trello [tells people of on its own](https://support.atlassian.com/trello/docs/receiving-trello-notifications/) because they follow a thing, such as a date on their item changing, does not make a change one that asks; putting someone on a card, assigning them an item and mentioning them does. So does archiving a board others see: it goes away for all of them, and bringing it back asks too. One only the person sees is archived and brought back without asking.

| Function | Does |
| --- | --- |
| `trello::members::get` | Who the account is, or another member by id or username |
| `trello::boards::list` | The account's boards: open, archived, all or starred |
| `trello::lists::list` | A board's lists, in board order |
| `trello::cards::list` | The cards of a board or of one list |
| `trello::cards::get` | One card |
| `trello::cards::create` | A new card in a list, with nobody on it |
| `trello::cards::update` | Change a card: title, description, due date, labels; move it to another list of its board; archive it |
| `trello::cards::move` | Take a card to a list of another board, without its history and the members who are not there (**asks**) |
| `trello::cards::set-members` | Say who is on a card (**asks**) |
| `trello::comments::create` | A comment on a card (**asks**) |
| `trello::comments::list` | A card's comments, and who wrote them |
| `trello::comments::update` | Reword one of the person's comments (**asks**) |
| `trello::comments::delete` | Remove a comment for good (**asks**) |
| `trello::cards::copy` | Copy a card into a list, with everything on it or only some (**asks**) |
| `trello::cards::delete` | Remove a card for good (**asks**) |
| `trello::checklists::list` | A card's checklists, their items and which are ticked |
| `trello::checklists::create` | Add an empty checklist to a card |
| `trello::checklists::delete` | Remove a checklist for good, with its items (**asks**) |
| `trello::check-items::create` | Add an item to a checklist |
| `trello::check-items::update` | Tick, untick, reword, date or move an item |
| `trello::check-items::update-telling` | Assign an item, or mention someone in it (**asks**) |
| `trello::check-items::delete` | Remove an item for good (**asks**) |
| `trello::attachments::list` | A card's files and links |
| `trello::attachments::create` | Attach a link to a card (**asks**) |
| `trello::attachments::create-on-own-board` | The same on a private board nobody but the person can see: they are alone on it, and it is in no Workspace, or in one only they are in, with no Enterprise above it, since the [admins of a paid Workspace](https://support.atlassian.com/trello/docs/workspace-admin-capabilities/) and of an Enterprise see its private boards too; where Trello does not say, it refuses |
| `trello::attachments::delete` | Remove a file or link for good (**asks**) |
| `trello::lists::create` | Add a list to a board |
| `trello::lists::update` | Rename a list, archive it, bring it back, or put it first or last |
| `trello::lists::move` | Take a list, with its cards, to another board, without their history and the members who are not there (**asks**) |
| `trello::labels::list` | A board's labels |
| `trello::labels::create`, `trello::labels::update` | Make a label, or change its name or color |
| `trello::labels::delete` | Remove a label for good, from every card too (**asks**) |
| `trello::boards::create` | Make a private board |
| `trello::boards::update` | Rename a board, describe it, or archive or bring back one nobody but the person can see, by the same look as `trello::attachments::create-on-own-board` takes |
| `trello::boards::archive-shared` | Archive a board others are on or can see: it is hidden, nobody can change it, and Trello tells its members; nothing is deleted (**asks**) |
| `trello::boards::set-visibility` | Set who sees a board: its members, its Workspace, which may then change it too, or anyone (**asks**) |
| `trello::boards::reopen` | Bring back an archived board others are on or can see (**asks**) |
| `trello::boards::move` | Take a board to another Workspace (**asks**) |
| `trello::boards::delete` | Remove a board for good, with its lists and cards (**asks**) |
| `trello::board-members::list` | Who is on a board, and as what |
| `trello::board-members::invite` | Invite someone to a board, by email or username; by username, not someone who is on it already (**asks**) |
| `trello::board-members::remove` | Take someone off a board and all its cards, with the automations they made there (**asks**) |
| `trello::workspaces::list` | The Workspaces the account is in |
| `trello::search::find` | Search cards and boards |
| `trello::notifications::list` | What Trello told the account about |

These need a right connect has asked Trello for only since this worker had them: `trello::boards::delete`, `trello::board-members::invite`, `trello::board-members::remove`, `trello::workspaces::list`, `trello::boards::move`, and `trello::boards::reopen` and `trello::boards::set-visibility` for a board that is in a Workspace. For an account connected before, they fail with `SignInRequired` and its link before Trello is asked.

### Guests a Workspace pays for

Bringing a board back, or moving it to another Workspace, can turn its guests into [multi-board guests](https://support.atlassian.com/trello/docs/multi-board-guests/): when a Workspace admin does it the Workspace pays for them, and when anyone else does they are taken off the board. So `trello::boards::reopen` and `trello::boards::move` first ask Trello for the board's new billable guests, and fail with `GuestsAffected`, changing nothing, when there are any. Trello's reference does not say what that answer looks like: anything but an empty list, or an object of nothing but empty lists, counts as guests or as "cannot tell", which refuses too, so they may refuse boards without guests until the answer has been seen. The person does it in Trello then.

An invitation that went out is answered with `sent: true` even when the board could not be read afterwards (`listed: null`), so it is not sent twice. One by username never makes such a guest: Trello refuses it without `allowBillableGuest`, which this worker does not send. An invitation by email has no such switch, and the line the person approves says so.

Not here: deleting a list, which Trello has no way to do (archive it), uploading a file, custom fields, reactions, stickers, stars and watching, marking notifications as read, and changing a Workspace or who is in it.

```sh
pnpm --filter connect dev
pnpm --filter trello dev
pnpm call trello::boards::list
pnpm call trello::cards::list '{"board_id":"…"}'
```

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Trello account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in ended: the person removed the app, or the refresh token ran out | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Trello or connect could not be reached; the sign-in is kept | Try a read again later. A change may have happened: look first, and only then make it again |
| `ServiceRefused` | Trello answered with an error, such as a card that does not exist | Read its `reason` |
| `NeedsPersonApproval` | A function that asks was called without the person's approval of exactly that call; nothing was sent | Ask again in a way the person can approve |
| `NotWhatWasApproved` | The id names something else than the call says; nothing was changed. `reason`: `reads_otherwise`, `other_board` for a copy that would go to another board than said or a move that would stay on the same one, `not_on_board` for a member who is not on the board, `other_members` when others are on the card than `taken_off` says or the item is someone else's than `username_now` says, `other_audience` for a copy, a moved card or list, a comment, a link or a board itself, whose board others see than said (anyone, its whole Workspace, or its members alone), or `not_found` for a comment not among the newest 1000 or a checklist not on the card | Read it again and ask with what it says now |
| `AsksFirst` | The change tells someone, changes who sees something, or takes a board away from others, so another function does it; nothing was changed. `reason` says which it was | Call the function in `function_id`, which asks the person |
| `NotAsAsked` | Trello took the change, and its answer does not show what was asked; `fields` names what, and `made` says that the thing with this `id` is new and exists. An update that replaced something answers `not_as_asked` instead, beside `before` | Look at it before trying again |
| `GuestsAffected` | Bringing the board back or moving it could make guests billable or take them off; nothing was changed | The person does it in Trello |
| `AlreadyOnBoard` | Who was invited is on the board already, in the `role` given; nothing was sent | The person changes a role in Trello |
| `UnexpectedAnswer` | Trello answered with something this worker cannot read | For a change, look before sending it again: it may have happened |

## Permissions

The reads change nothing, so agents may call them without approval, and they say so to MCP hosts (`readOnly`). The writes marked **asks** refuse without the person's approval of exactly that call. The others do not ask by themselves, so whether an agent's call of one waits is the deployment's gate to say ([`iii-permissions.yaml`](iii-permissions.yaml)).

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Trello signs in, where its API is, whose a sign-in is |
| `src/contracts.ts` | The functions' contracts, those in the `*-contracts.ts` files, one per thing, included |
| `src/fields.ts`, `src/shapes.ts` | The fields and failures the contracts share; what Trello answers |
| `src/boards.ts`, `src/cards.ts` | The handlers of the first reads and of creating and changing cards |
| `src/board-changes.ts`, `src/board-sharing.ts`, `src/board-members.ts`, `src/list-changes.ts`, `src/card-changes.ts`, `src/checklists.ts`, `src/check-items.ts`, `src/comments.ts`, `src/labels.ts`, `src/attachments.ts`, `src/find.ts` | The other handlers |
| `src/who.ts`, `src/asks-first.ts` | Who is on a board; how a function that runs refuses what belongs to one that asks |
| `src/failures.ts` | How a change is refused, or answered otherwise than asked |
| `src/approved.ts` | Checking that an approved call's id names what the person read |
| `src/lines.ts`, `src/mentions.ts` | The lines that name people, whole, and whom a text mentions |
| `src/words.ts`, `src/visibility.ts` | The line a person approves, shortened to what the gate shows of it; who sees a board |
| `tests/` | The handlers against a stand-in for connect |
