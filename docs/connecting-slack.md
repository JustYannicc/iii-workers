# Connecting Slack workspaces

What an engine needs before iii's stock `slack` worker reads Slack as a person, in each workspace they connect, with the token handed to it by [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect) and never typed anywhere. `slack` 0.2.9 and later take a person's user token on its own, several workspaces, and tokens by `secret://` reference ([iii-hq/workers#2111](https://github.com/iii-hq/workers/pull/2111)).

## How it fits together

- **`slack`** serves Slack's functions (`slack::search::messages`, `slack::conversations::history`, …). Its settings name each workspace's token by reference, never by value: `workspaces.work.user_token: secret://SLACK_WORK_USER_TOKEN`, and one such entry per workspace.
- **`connect`** signs the person in to each workspace through Slack's consent page, as an account of the service `slack` (`work`, `personal`), and keeps `SLACK_<ACCOUNT>_USER_TOKEN` holding that account's token, with `slack` and `connect` as its readers. Those readers are what connect asks of the secrets worker, not a wall against other workers: in iii's stock secrets worker any worker on the engine can write any secret and add itself as a reader of one ([what connect's declarations hold against](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#services-whoever-runs-the-engine-declares)). Stock `slack` registers no service with connect, so whoever runs the engine declares it, in the file connect's `CONNECT_DESCRIPTIONS_FILE` names ([Services whoever runs the engine declares](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#services-whoever-runs-the-engine-declares)), with `slack` as the entry's owner and `deliver: { worker: "slack", secret: "SLACK_{ACCOUNT}_USER_TOKEN" }`. A delivery to the entry's own owner is authorised by the declaration itself: there is no Allow step.
- **One Slack app**, created once by whoever runs the engine, signs in every workspace. It asks only for user scopes, so it acts as the person who signs in and has no bot.

## The declaration

One entry in the declarations file, beside any others:

```json
{
  "owner": "slack",
  "description": {
    "id": "slack",
    "name": "Slack",
    "api": {
      "base_url": "https://slack.com",
      "failed": { "field": "ok", "equals": false },
      "token_refused": {
        "field": "error",
        "values": [
          "invalid_auth",
          "token_revoked",
          "account_inactive",
          "not_authed"
        ]
      }
    },
    "auth": {
      "type": "oauth2",
      "client": { "type": "operator" },
      "issuer": "https://slack.com",
      "authorization_endpoint": "https://slack.com/oauth/v2/authorize",
      "token_endpoint": "https://slack.com/api/oauth.v2.access",
      "scopes": [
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
      ],
      "scope_param": "user_scope",
      "scope_separator": ",",
      "token_path": "authed_user",
      "checks_pkce": false
    },
    "identity": { "path": "/api/auth.test", "id": "user_id", "name": "user" },
    "connecting": {
      "app_from": {
        "url": "https://github.com/JustYannicc/iii-workers/blob/main/docs/connecting-slack.md",
        "how": "Create the app from the manifest on that page, add the redirect address shown here, turn on distribution, then give its Client ID and Client Secret here."
      }
    },
    "deliver": { "worker": "slack", "secret": "SLACK_{ACCOUNT}_USER_TOKEN" }
  }
}
```

- `scope_param` and `token_path`: Slack takes a person's own scopes as `user_scope` and answers their token under `authed_user`.
- `checks_pkce: false`: Slack checks a PKCE verifier only for an app turned into a public client (`pkce_enabled`), which the manifest below does not do, so connect opens the sign-in in a new tab rather than in iii's browser.
- `slack`'s settings name the same secrets: `default_workspace: work`, `workspaces.work.user_token: secret://SLACK_WORK_USER_TOKEN`, and one such entry per workspace.

## The app, once

1. At [api.slack.com/apps](https://api.slack.com/apps): **Create New App**, **From a manifest**, in any one of your workspaces, and paste the manifest below.
2. **OAuth & Permissions**, **Redirect URLs**: add `<public_url>/connect/callback`, where `public_url` is connect's setting, the address a person's browser reaches the engine's `http` worker at, over HTTPS (the Slack row on the Connections page shows the exact address). Save.
3. **Manage Distribution**: turn on public distribution, so the app can be installed in a workspace other than the one it was created in. Slack lists it nowhere; only someone with the consent link can install it.
4. **Basic Information**: give connect the **Client ID** and **Client Secret** in the Slack row's app form on the Connections page. The secret goes to the secret store with connect as its reader.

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

For each workspace, once, on the Connections page in iii's console, in the **Slack** row: press **Connect Slack** (the first account is saved as `main`; its menu's **Rename** gives it the name the `slack` worker's settings use, such as `work`) or **Add another account** with its name (`personal`), pick the workspace at Slack and agree. connect then writes that workspace's token for `slack`, and `slack` reads it at once. A workspace whose admins approve apps first shows Slack's request page instead: the app is installed once an admin approves it, and connecting again then goes through.
