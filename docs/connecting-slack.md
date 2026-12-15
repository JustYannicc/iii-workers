# Connecting Slack workspaces

What an engine needs before iii's stock `slack` worker reads Slack as a person, in each workspace they connect, with the token handed to it by [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect) and never typed anywhere. It needs the `slack` worker with the changes offered as [iii-hq/workers#2111](https://github.com/iii-hq/workers/pull/2111): a person's user token on its own, several workspaces, tokens by `secret://` reference. Until a release carries them, it runs from a fork.

## How it fits together

- **`slack`** serves Slack's functions (`slack::search::messages`, `slack::conversations::history`, …). Its settings name each workspace's token by reference, never by value: `workspaces.work.user_token: secret://SLACK_WORK_USER_TOKEN`, and one such entry per workspace.
- **`connect`** signs the person in to each workspace through Slack's consent page, as an account of the service `slack` (`work`, `personal`), and, once the person allows it on the Accounts page, keeps `SLACK_<ACCOUNT>_USER_TOKEN` holding that account's token, readable by `slack` and `connect` alone. That is connect's `deliver`: the service's description says `deliver: { worker: "slack", secret: "SLACK_{ACCOUNT}_USER_TOKEN" }`, and connect's `CONNECT_DELIVER_TO` names `{"slack": ["slack"]}`.
- **One Slack app**, created once by whoever runs the engine, signs in every workspace. It asks only for user scopes, so it acts as the person who signs in and has no bot.

## The app, once

1. At [api.slack.com/apps](https://api.slack.com/apps): **Create New App**, **From a manifest**, in any one of your workspaces, and paste the manifest below.
2. **OAuth & Permissions**, **Redirect URLs**: add `<public_url>/connect/callback`, where `public_url` is connect's setting, the address a person's browser reaches the engine's `http` worker at, over HTTPS (connect's Accounts page shows the exact address). Save.
3. **Manage Distribution**: turn on public distribution, so the app can be installed in a workspace other than the one it was created in. Slack lists it nowhere; only someone with the consent link can install it.
4. **Basic Information**: give connect the **Client ID** and **Client Secret** in the Slack row's app form on the Accounts page. The secret goes to the secret store with connect as its reader.

```json
{
  "display_information": {
    "name": "iii",
    "description": "Reads Slack as you, for iii's slack worker."
  },
  "oauth_config": {
    "scopes": {
      "user": [
        "search:read",
        "channels:read",
        "channels:history",
        "groups:read",
        "groups:history",
        "im:read",
        "im:history",
        "mpim:read",
        "mpim:history",
        "users:read",
        "users:read.email",
        "users.profile:read",
        "reactions:read",
        "pins:read",
        "files:read"
      ]
    }
  },
  "settings": {
    "org_deploy_enabled": false,
    "socket_mode_enabled": false,
    "token_rotation_enabled": false
  }
}
```

Token rotation stays off: a user token then never expires, and connect uses it until Slack refuses it (`invalid_auth`, `token_revoked`), when the account asks its owner to sign in again.

## Scopes

Read scopes only, for the reads of `slack`:

| Scopes | For |
| --- | --- |
| `search:read` | `slack::search::messages` |
| `channels:read`, `groups:read`, `im:read`, `mpim:read` | `slack::conversations::list`, `::info`, `::members`, `slack::users::conversations` |
| `channels:history`, `groups:history`, `im:history`, `mpim:history` | `slack::conversations::history`, `::replies` |
| `users:read`, `users:read.email`, `users.profile:read` | `slack::users::list`, `::info`, `::lookup-by-email`, `::profile-get` |
| `reactions:read`, `pins:read`, `files:read` | `slack::reactions::get`, `slack::pins::list`, `slack::files::info`, `::list`, `::download` |

Posting, reacting, pinning and uploading need `chat:write`, `reactions:write`, `pins:write`, `files:write` and `bookmarks:write`. Add them to the manifest only when the person wants those functions to work; every workspace connected before then signs in again to grant them.

## What only the workspace's member can do

For each workspace, once, on the Accounts page under **Slack**: press **Connect Slack** (the first account is saved as `main`; its menu's **Rename** gives it the name the `slack` worker's settings use, such as `work`) or **Add another account** with its name (`personal`), pick the workspace at Slack and agree. Then, on connect's `/connect` page, **Review** each account's hand-over to `slack` and **Allow slack**. Only a login connect's `CONNECT_ALLOW_LOGINS` names can allow one. A workspace whose admins approve apps first shows Slack's request page instead: the app is installed once an admin approves it, and connecting again then goes through.
