# slack-user

Slack as functions on the engine, acting as the person who signed in: search their messages, read their channels, direct messages and threads, look people up, post and react in their name. Each account is one person in one workspace, connected through [`signalbox-connect`](../connect) with Slack's own sign-in; someone in two workspaces connects two accounts.

The worker holds no token and has no settings. It tells connect how Slack signs people in, and sends every request through `connect::request`, which adds the account's token.

## Why `slack-user` and not `slack`

iii publishes a worker named `slack`: a bot that answers @mentions with an agent and offers `slack::*` functions with a bot token of its own. An engine takes one worker per name and one owner per function id, so this one is `slack-user` with functions under `slack-user::`, and both can run on the same engine. The difference is in the name: this one is the person, that one is a bot.

## Connect an account

Slack needs an OAuth app that whoever runs the engine registers once at [api.slack.com/apps](https://api.slack.com/apps) (or reuses):

1. **OAuth & Permissions → Redirect URLs**: add `<public_url>/connect/callback`, as `connect::clients::list` shows it. Slack takes only HTTPS here.
2. **OAuth & Permissions → User Token Scopes**: the scopes in [`src/service.ts`](src/service.ts). No bot scopes are needed. An app that already has more user scopes works: the sign-in asks only for these.
3. **Manage Distribution → Activate Public Distribution**, if the app is to be installed in a workspace other than the one it was made in. This is not a listing in Slack's marketplace.
4. Put the app's client secret in the secret store with `signalbox-connect` as its reader, then `pnpm call connect::clients::set '{"service":"slack-user","client_id":"…","client_secret":"secret://SLACK_CLIENT_SECRET"}'`.

Then a person opens `<public_url>/connect`, presses **Connect Slack**, picks the workspace at Slack and agrees. For a second workspace they connect again under another name.

**When a workspace requires approved apps.** A workspace owner can allow only approved apps. A member who signs in to an app that is not approved yet cannot finish; where the owner allows requests, Slack offers to send one, sometimes with a required comment. It goes to the workspace's owners, or to the app managers they chose, as a Slack notification; approving it approves this app with the scopes it asks for. An app already approved there with these scopes or more needs no new request. On an Enterprise organization an org owner's policy can turn approval on for every workspace.

**Token rotation.** Leave it off. Slack's user tokens then never expire, and connect keeps one until Slack refuses it. Renewing a rotated user token through connect has not been tried.

**One account per person in an Enterprise organization.** Slack gives a person one user id across the workspaces of an Enterprise organization, and connect keeps one account per person, so it connects only one of those workspaces. Workspaces that are not in one organization each connect as their own account.

**Slack's limits for apps outside its Marketplace.** Since 29 May 2025, a new install of an app that is distributed to other workspaces but not listed in Slack's Marketplace may read `conversations.history` and `conversations.replies` once a minute, 15 messages at a time. Apps a workspace built for itself keep the usual limits. With such an app, `slack-user::messages::list` and `slack-user::messages::replies` return at most 15 messages a page, and a second call within the minute is refused with status 429; search and the rest are not affected.

Slack's sign-in differs from plain OAuth: it takes the person's scopes as `user_scope`, hands their token back under `authed_user`, and answers a refused token with HTTP 200 and `ok: false`. The description in `src/service.ts` says all three with connect's `auth.scope_param`, `auth.token_path` and `api.token_refused`; a connect that does not know those fields cannot finish a Slack sign-in.

## Functions

Every function takes `account`, the name of a connected Slack account, and uses the default account without it.

| Function | Does | Writes |
| --- | --- | --- |
| `slack-user::messages::search` | Messages matching a Slack search, one page |  |
| `slack-user::messages::list` | One conversation's messages, newest first |  |
| `slack-user::messages::replies` | One thread |  |
| `slack-user::messages::post` | Post as the person, in a conversation or a thread | yes |
| `slack-user::messages::permalink` | The address of one message |  |
| `slack-user::reactions::add` | React with an emoji as the person; again is not an error | yes |
| `slack-user::conversations::list` | The person's channels and direct messages, or every public channel |  |
| `slack-user::conversations::get` | One conversation |  |
| `slack-user::users::get` | One person by id |  |
| `slack-user::users::list` | Everyone in the workspace |  |
| `slack-user::users::find` | One person by email address |  |

```sh
pnpm --filter signalbox-connect dev
pnpm --filter slack-user dev
pnpm call slack-user::messages::search '{"account":"work","query":"release"}'
```

What Slack's Web API offers beyond these (files, scheduling, reminders, admin) is not here yet.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Slack account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | Slack refused the token: the person removed the app, was deactivated, or the token was revoked | A person signs in again with its `sign_in_url` |
| `ServiceUnavailable` | Slack or connect could not be reached | Try again later |
| `SlackRefused` | Slack answered `ok: false`; `error` is its code, `needed` the missing scope for `missing_scope` | `not_in_channel` and `channel_not_found`: the person is not in that conversation |
| `ServiceRefused` | Slack answered with an HTTP error, such as 429 for too many calls | Read its `reason`; for 429, wait |
| `UnexpectedAnswer` | Slack answered with something this worker cannot read | For a post, look before sending it again: it may have happened |

## Permissions

Everything but `slack-user::messages::post` and `slack-user::reactions::add` only reads, is marked `readOnly`, and may be called by agents without approval. Those two appear under the person's name and need approval.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Slack signs people in, its scopes, and Slack's `ok: false` as a failure |
| `src/shapes.ts` | The fields of Slack's messages, conversations and people this worker keeps |
| `src/contracts.ts` | The functions' contracts |
| `src/messages.ts`, `src/people.ts` | The handlers |
| `tests/` | The handlers against a stand-in for Slack behind a stand-in for connect |
