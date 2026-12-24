# trello

Trello's boards, lists, cards and what is on them as functions on the engine, for any Trello account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

The worker holds no token. It tells connect how Trello signs people in and where its API is, and sends every request through `connect::request`, which adds the account's token.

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

Trello accounts are connected through `connect`, with an OAuth app set up once. The settings are about the [event](#events); every one can be changed in iii's console while the worker runs:

| Setting | Default | Meaning |
| --- | --- | --- |
| `pollSeconds` | `60` | Seconds between two looks at an account while something observes its event (30 to 3600) |
| `eventAccounts` | empty | The accounts that are looked at, by their names on the Connections page; empty for every connected Trello account |
| `dueLimit` | `1000` | Changes that may wait to go out before a look is held |
| `eventAttempts` | `5` | Tries at a change whose delivery may have landed, before it is passed over |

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

## Events

| Event | Reports |
| --- | --- |
| `trello::on-card-changed` | One thing somebody did to a card on an open board the account is a member of, by `kind` |

| `kind` | Told when |
| --- | --- |
| `created` | A card is new, copied, sent in by email, or made from a checklist item |
| `moved` | It went to another list, or came to this board from another |
| `left` | It was taken from this board to another |
| `commented` | A new comment, with its `comment_id` |
| `done` | It was marked complete |
| `archived`, `restored` | It was archived, or sent back to the board |
| `deleted` | It is gone for good, and `trello::cards::get` no longer finds it |
| `changed` | Its title, description, dates or cover was changed, a member, a checklist or an attachment was added or removed, or an item was ticked or unticked. Whether Trello tells of a removed attachment its pages do not agree on |

It carries `account`, `board_id`, `card_id`, `kind`, `at` (Trello's time, in UTC) and `event_id`. `list_id` is the list the card was in right after, or was taken from with `left` and `deleted`, and `from_list_id` the one it was in before a move within a board: each only where Trello says. `by_account` says whether it was done as this account, by the person, an app of theirs or this worker, and is missing when Trello does not say who did it. No event carries a name, a text, a person or a short link: read the card with `trello::cards::get`, a comment with `trello::comments::list`.

```ts
worker.registerFunction("desk::on-ready", async ({ input }) => {
  await prepare(input.account, input.card_id);
  return null;
});
worker.observe(
  {
    function_id: "trello::on-card-changed",
    filters: {
      "input.kind": { $eq: "moved" },
      "input.list_id": { $eq: "<the list's id>" },
    },
    capture: ["input"],
  },
  "desk::on-ready"
);
```

Trello's [webhooks](https://developer.atlassian.com/cloud/trello/guides/rest-api/webhooks/) need an address Trello can reach, so the worker asks every `pollSeconds`, only while something observes the event. `trello::on-card-changed::poll` is that look; call it to look now, unless Trello asked for a wait.

| Requests a look | When |
| --- | --- |
| 1 for the account's open boards, with when each was last active | always |
| 1 for the card actions of a board that was not active lately, each in its turn | the account has such a board, at each check |
| 1 for the card actions of each board active since it was last read, or in the last five minutes before that | such a board |

A quiet account takes 2 requests a minute, 120 an hour, and a board somebody works on about 60 more an hour. Trello's [limits](https://developer.atlassian.com/cloud/trello/guides/rest-api/rate-limits/) are 100 requests in 10 seconds for each token and 300 for the app's key, all its accounts together. A board with more than 50 card actions to read, or in its last five minutes, is read 50 at a time, each page a look of its own with its list of boards, and its last five minutes once more at the end: 120 actions within two minutes on one of five boards take 13 requests at each check while they are in those five minutes. The worker pauses half a second between two boards and reads one account after another, so it takes at most about 20 in 10 seconds, also while it reads on after an absence. The limit of 100 in 15 minutes on `/1/members/` does not count these: Trello leaves `/1/members/me/boards` out of it. When Trello refuses with 429 at the start of a look, that account waits as long as a `Retry-After` asks, and longer after each refusal in a row, up to 30 minutes. In the middle of one, what was read is kept (`limit_reached`), and the account is asked nothing (`still_waiting`) until the `Retry-After` is over, a minute where Trello gives none and an hour at most. So it does when no board answers and Trello says how long to wait.

Why it reads board by board: Trello documents [actions](https://developer.atlassian.com/cloud/trello/guides/rest-api/api-introduction/) "at the Board or at the Card level", and of `/members/{id}/actions` only that it lists "the actions for a member", which leaves open whether other people's are among them. Its boards can also bring their actions along in one answer, but then one board that fails takes every other with it.

What a subscriber may rely on:

- **At least once.** The place in `state` moves only after every change behind it was sent: act once per `event_id`. It is the account, the card and Trello's own id of the action, the same in every copy of the worker.
- **One event for each thing done,** also when several happen to a card between two looks. An update that changes several things at once is told as the first that fits of `archived` or `restored`, `done`, `moved`, `changed`. A card taken between two boards of the account comes twice, `left` at one and `moved` at the other.
- **The order is not promised.** Within a look it is oldest first; after an absence each board is read from the newest back, 50 actions at a time.
- **What is not reported.** Trello [leaves out](https://developer.atlassian.com/cloud/trello/guides/rest-api/action-types/) of a board's actions: labels put on or taken off, a comment reworded or deleted, a checklist item added, reworded or deleted, custom fields, and votes. The worker leaves out a comment that was copied along with a card and a checklist that was renamed. It also leaves out a card dragged up or down its own list. Archiving or moving a whole list is done to the list, so its cards say nothing. Trello does not say what stays of the actions of a card that is deleted: what happened to it before may be missing when it was not read yet.
- **Which boards.** Those the account is a member of and that are open. A board it only can see, through its Workspace or because it is public, is not read. What is done just before a board is archived is told if the board is brought back within a day of going. A board new to the account is read from the last look on. An account whose sign-in Trello limits to one Workspace reports that Workspace's boards.
- **When.** A first look starts from now, to the second. Each look reads the last five minutes of a board again and leaves out what it told, since Trello does not say whether an action can show up late; one that takes longer is missed. A board whose last activity Trello does not move is still read in its turn, one board a check.
- **While nothing observes, nothing is lost** that Trello still has: the first subscriber back gets everything done since. Trello documents no end to how long it keeps actions. While others observe, one that is away misses what they got.
- **An account is a person at Trello.** When its name is given to another, the event starts from now there (`account_changed`). Renamed, it starts from now under its new name. One that needs a person to sign in is left out until they did, then goes on from where it stood.
- **Gone with the account.** The places and what is due behind them are deleted from `state` when the person removes the account on Connections, through [`removed-accounts`](https://github.com/JustYannicc/iii-workers/tree/main/packages/removed-accounts). They hold ids and times.
- **Bounded.** A look asks for 45 seconds and tells about 100 changes; the boards it did not get to come first next time (`boards_left`). A board that fails holds up no other and goes on from where it stood (`board_failed`). An action that cannot be read is named under `unreadable` and passed over. Of more than 1,000 card actions on one board within one second, those Trello does not give are passed over (`crowded_second`). A change the engine refused stays due until it goes out; one that may have been sent is tried `eventAttempts` times, then passed over with `gave_up`. While `dueLimit` changes wait, the look is held and says `due_full`.

`live/events.ts` proves it on a scratch engine against Trello boards in memory: changes in two accounts, 70 cards copied at once, and around a restart of the worker, each once, with no word of theirs in an event, the engine's logs or what is kept. How Trello behaves is from its documentation; no connected account was used. What it says an update replaced (`old`) is documented by one example, a due date, and the fields for a move, archiving and marking complete are read the same way.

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

The reads change nothing, so agents may call them without approval, and they say so to MCP hosts (`readOnly`). The writes marked **asks** refuse without the person's approval of exactly that call. The others do not ask by themselves, so whether an agent's call of one waits is the deployment's gate to say ([`iii-permissions.yaml`](iii-permissions.yaml)). Agents are denied the event with its poll, the settings hook, and `trello::on-account-removed`, which deletes what is kept about a removed account.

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
| `src/events.ts`, `src/event-contracts.ts`, `src/settings.ts` | The event: whose a place is, which boards are read, and its settings |
| `src/board-actions.ts`, `src/trello-time.ts` | What was done on a board since the last look: the request, its paging, Trello's clock |
| `src/card-actions.ts` | What an action says happened to a card |
| `tests/` | The handlers against a stand-in for connect |
| `tests/fake-boards.ts`, `tests/events-world.ts`, `live/` | Trello boards in memory for the event, its test worker, and its proof on an engine |
