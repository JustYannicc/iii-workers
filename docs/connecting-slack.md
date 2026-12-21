# Connecting Slack workspaces

Connect each Slack workspace as a separate account. You sign in at Slack, then decide on the Connections page whether iii's stock `slack` worker may use that account. You never have to copy a user token yourself. [`slack` 0.2.9 and later](https://github.com/iii-hq/workers/pull/2111) support user tokens without a bot, multiple workspaces and `secret://` references.

## How it fits together

- **Whoever runs the engine** creates one Slack app for all workspaces and declares Slack in [Connect](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#services-whoever-runs-the-engine-declares). The declaration adds the Slack row and names the worker that can receive a copy. It copies nothing on its own.
- **The workspace member** grants the app access at Slack. Connect keeps the sign-in and waits for the member to choose **Allow slack** on its review page before copying the user token for `slack`. Each account needs its own approval.
- **The `slack` worker** reads the copy by reference and uses it to act as the member in that workspace. For example, `slack::search::messages` searches as that person.

Connect asks the secrets worker to let only `connect` and `slack` read the copy. This relies on trusting the other workers on the engine. With iii's stock secrets worker, any worker on the engine can write any secret and add itself as a reader. See [what Connect's declarations hold against](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#services-whoever-runs-the-engine-declares).

## The declaration

Add this entry to the `services` array in the JSON file named by `CONNECT_DESCRIPTIONS_FILE`. Put `deliver_on_allow` beside `description` and set `reader` to the entry's `owner`. Omit both `description.deliver` and `store_as`. Connect reads the file only at startup, so restart Connect after editing it.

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
    }
  },
  "deliver_on_allow": {
    "secret": "SLACK_{ACCOUNT}_USER_TOKEN",
    "reader": "slack"
  }
}
```

Slack takes user scopes in `user_scope` and returns the user token and granted scopes under `authed_user`. Connect uses `token_path` to read both. Keep `checks_pkce` false for the app below. Slack checks a PKCE verifier only for public clients, so Connect opens this sign-in in a new tab.

### Before anyone signs in

- Check the Slack entry in `connect::declared::status` for `outcome: "accepted"` and `deliver: "on_allow"`. Older versions of Connect can show the row while ignoring `deliver_on_allow` and making no copy.
- Set up [Connect's Allow page](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#every-route-goes-through-this-page) and list the member's Tailscale login in `CONNECT_ALLOW_LOGINS`. **Review** needs a tailnet address. Set `tailnet_url` if `public_url` is outside the tailnet. Without a tailnet address, the row explains why **Review** is missing.
- Give each workspace its own `user_token` reference in the `slack` settings. Connect substitutes the account name in capitals for `{ACCOUNT}`, changing hyphens to underscores. For an account named `work`, set `workspaces.work.user_token` to `secret://SLACK_WORK_USER_TOKEN` and, if it is the default workspace, set `default_workspace` to `work`.
- Check that the secret name is free. If it holds a token stored by hand, **Allow slack** fails and Connect leaves that token untouched. Choose an unused name for the copy. For example, name or rename the Connect account `office` and point the workspace's `user_token` at `secret://SLACK_OFFICE_USER_TOKEN`. If you already tried to approve the copy, open **Review** again for the renamed account and choose **Allow slack**.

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

Posting, reacting, pinning, uploading and managing bookmarks need additional scopes (`chat:write`, `reactions:write`, `pins:write`, `files:write` and `bookmarks:write`). If you want any of these actions, add the corresponding scopes to both the app manifest and the declaration. Restart Connect to load the updated declaration, then sign in again and approve the new permissions for each affected workspace.

## What only the workspace's member can do

Repeat these steps for each workspace.

1. Open **Connections** in iii's console. In the **Slack** row, choose **Connect Slack** for the first workspace. For each additional workspace, choose **Add another Slack account** and give the account a name.
2. In the new tab, choose the workspace and consent at Slack. If Slack asks you to request admin approval, wait for approval and connect again.
3. Return to **Connections**. The account shows **Not in use yet**. Make sure its name matches the token reference in the `slack` settings. The first account starts as `main`. Use **Name it** or **Rename** to change it to `work` for the example above.
4. Choose **Review** beside that account. You may see “Connect could not check all the permissions granted to this account.” If so, return to **Connections** and choose **Reconnect** from that account's menu. Sign in to the same workspace, then choose **Review** again.
5. When Connect asks **Let slack use your Slack sign-in?**, check the account, your Slack identity, the receiving worker (`slack`) and the scopes Slack granted. Choose **Allow slack** to let Connect copy this account's token, or **Cancel** to leave it with Connect. Each workspace needs its own approval.

### When to approve again

If Slack adds or removes a granted scope, Connect withdraws that account's token copy, even if the same person signs in again. Choose **Review** for the affected account, check the new permissions and choose **Allow slack** if you agree.

If Connect saved an older approval without a fingerprint of the granted scopes, choose **Review** and **Allow slack** again. If the sign-in itself lacks the full scope list, use **Reconnect** first as described in step 4.

Reordering or repeating scopes leaves approval in place. If a token renewal omits the scope list, Connect uses the previously recorded list when available.
