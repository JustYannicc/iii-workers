# trello

Trello's boards, lists and cards as functions on the engine, for any Trello account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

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

With connect and this worker running, open the Connections page in iii's console, give the account a name, such as `work`, and press **Connect Trello**. Trello asks for consent; the person comes back connected. An agent can hand over the same thing as a link with `connect::accounts::sign-in` `{"service":"trello","account":"work"}`.

## How Trello signs in

Trello's OAuth 2.0 runs on Atlassian's authorization server (`auth.atlassian.com`, authorization code with PKCE), but with a client and scopes of its own. So Trello is a service by itself, not part of an Atlassian suite: a Trello sign-in cannot cover Jira or Confluence, and theirs cannot cover Trello. Access tokens last an hour; each renewal hands out a new refresh token and spends the old one, and an unused refresh token expires after 90 days.

Trello also has older ways in, which this worker does not use: an API key with a user token from `trello.com/1/authorize`, and OAuth 1.0. Connect carries neither; OAuth 2.0 is the newest of the three.

## Functions

Every function takes `account`, the name of a connected Trello account, and uses the default account without it. Ids are Trello's own; a board or card also takes its short link, the code in its address.

| Function | Does |
| --- | --- |
| `trello::members::get` | Who the account is, or another member by id or username |
| `trello::boards::list` | The account's boards: open, archived, all or starred |
| `trello::lists::list` | A board's lists, in board order |
| `trello::cards::list` | The cards of a board or of one list |
| `trello::cards::get` | One card |
| `trello::cards::create` | A new card in a list |
| `trello::cards::update` | Change a card: title, description, due date, labels, members; move it to another list; archive it |
| `trello::comments::create` | A comment on a card |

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
| `ServiceUnavailable` | Trello or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Trello answered with an error, such as a card that does not exist | Read its `reason` |
| `UnexpectedAnswer` | Trello answered with something this worker cannot read | For a change, look before sending it again: it may have happened |

## Permissions

The five reads change nothing, so agents may call them without approval, and they say so to MCP hosts (`readOnly`). `trello::cards::create`, `trello::cards::update` and `trello::comments::create` write in the person's name where others on the board see it: they need approval ([`iii-permissions.yaml`](iii-permissions.yaml)). Deleting a card is not offered; archiving is, through `trello::cards::update`.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Trello signs in, where its API is, whose a sign-in is |
| `src/contracts.ts` | The functions' contracts and the shapes of a member, board, list, card and comment |
| `src/boards.ts`, `src/cards.ts` | The handlers |
| `tests/` | The handlers against a stand-in for connect |
