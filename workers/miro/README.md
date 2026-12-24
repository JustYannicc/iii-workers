# miro

Miro boards and what is on them as functions on the engine, for any Miro account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

The worker holds no token and has no settings. It tells connect how Miro signs people in, and sends every request through `connect::request`, which adds the account's token.

## Install

```sh
iii call compose::add worker=miro worker=connect
```

## Quickstart

With a Miro app set up and an account connected (below):

```sh
iii call miro::boards::list limit=5
# { "boards": [ { "id": "uXjVOD6Lu8c=", "name": "…", "description": "…", "owner": { "id": "…", "name": "…" }, "team": { … }, "view_link": "…", … } ], "next_offset": 5, "total": … }

iii call miro::boards::read board_id=uXjVOD6Lu8c=
# { "board": { … }, "text": "## <frame title>\n- sticky note: …", "items": [ { "id": "…", "type": "sticky_note", "text": "…", "parent_id": "…", … } ], "truncated": false }
```

## Configuration

No settings: Miro accounts are connected through `connect`.

### Set up once: a Miro app

Miro lets no app register itself, so whoever runs the engine creates one Miro app and gives it to connect. After that everyone connects with one click.

1. In Miro, open **Settings → Your apps** (the Developer Hub) and create an app in the team you will connect.
2. Set its **Redirect URI for OAuth2.0** to `<public_url>/connect/callback`; `connect::clients::list` shows the exact address.
3. Tick `boards:read` and `boards:write`, which are all its REST API has outside Miro's Enterprise plan; the others listed for every plan (microphone, screen, webcam) are for apps that run inside a board. Turning on **expiring access tokens** is better: a stolen token then stops working within the hour.
4. On the Connections page in iii's console, **Set up the app**: give the app's client ID and paste its secret: the console keeps the secret in the secret store with connect as its only reader (`connect::clients::set` is the page's alone).

An app that is not shared on Miro's marketplace can only be installed in the team it was made in, and by people in that team; Miro calls that a draft app. Installing it in another team needs the app shared, or its own app.

### Connect an account

Open the Connections page in iii's console and press **Connect Miro**. Miro asks which team to give access to: a token reaches the boards of that one team. To reach a second team, add another account on Miro's row and sign in as another Miro user; connect keeps one Miro user to one account.

An agent can hand over the same thing as a link: `connect::accounts::sign-in` with `{"service":"miro"}`.

## Functions

Every function takes `account`, the name of a connected Miro account, and uses the default account without it. A board's id is the part after `/board/` in its link.

| Function | Does |
| --- | --- |
| `miro::boards::list` | The boards the account can see, the last opened first (with `team_id`, the last changed); `query` searches names and descriptions |
| `miro::boards::get` | One board's name, description, owner, team and link |
| `miro::boards::read` | Everything on a board as text, frame by frame, with the items behind it; up to `max_items` (1000) |
| `miro::items::list` | One page of a board's items, optionally of one type |
| `miro::items::get` | One item |
| `miro::sticky-notes::create` | Puts a sticky note on a board; asks the person |
| `miro::texts::create` | Puts text on a board; asks the person |

An item's `text` is what it says as plain text: Miro keeps a note's words as HTML, and the worker removes the markup. A card's text is its title and description, a frame's its title, an image's or document's its title; `url` is where an embed points; for an image or document it is the file in Miro's API, which opens only through the account, not in a browser. Reading a board takes one request per 50 items, so a big board takes a while.

```sh
pnpm --filter connect dev
pnpm --filter miro dev
pnpm call miro::boards::list '{"limit":5}'
pnpm call miro::boards::read '{"board_id":"uXjVOD6Lu8c="}'
```

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Miro account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | Miro ended the sign-in, or the app was removed from the team | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Miro or connect could not be reached | Try again later |
| `ServiceRefused` | Miro answered with an error, such as a board the account cannot see | Read its `reason` |
| `NeedsPersonApproval` | A note or text without the person's approval of exactly this call; nothing was sent | Ask in a way the person can approve |
| `NotAsApproved` | The board, or the frame, is not called what the call says any more; nothing was put on it | Read it again with `miro::boards::get`, a frame with `miro::items::get`, and ask with its name now |
| `UnexpectedAnswer` | Miro answered with something this worker cannot read | For a note or text, look at the board before sending it again: it may be there |

## Permissions

The five reads change nothing, so agents may call them without approval. `miro::sticky-notes::create` and `miro::texts::create` write in the person's name where everyone on the board sees it, and this worker cannot take back what it put there: each runs only on the person's approval of exactly that call ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)). A call carries the board's name, so the person reads which board it is; one called otherwise by then is left alone (`NotAsApproved`). Put both in approval-gate's `always_ask`.

## What it leaves out

Miro's REST API has about 180 operations. This worker has the ones a person reading and adding to boards needs. Not here: changing or deleting items, shapes, cards, frames, connectors, tags, groups, images and documents by upload, board members and sharing, copying or creating boards, and the Enterprise administration (organizations, teams, projects, user groups, audit logs, legal holds, board exports, data classification). Each is one more contract and handler when someone needs it.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Miro signs people in, whose a token is, and the shape of an id |
| `src/contracts.ts` | The functions' contracts and the shapes of a board and an item |
| `src/answers.ts` | What Miro answers, and how it becomes a board, an item and a board's text |
| `src/functions.ts`, `src/lines.ts` | The handlers, and the line the person approves |
| `tests/` | The handlers against a stand-in for connect |
