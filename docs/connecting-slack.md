# Connecting Slack workspaces

Connect each Slack workspace as a separate account. You sign in at Slack, and iii's stock `slack` worker can use that account. You never have to copy a user token yourself. [`slack` 0.2.9 and later](https://github.com/iii-hq/workers/pull/2111) support user tokens without a bot, multiple workspaces and `secret://` references.

## How it fits together

- **Whoever runs the engine** declares Slack once in [Connect](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#services-whoever-runs-the-engine-declares). They also make a small Slack app in each workspace, from a link that fills it in. The declaration adds the Slack row and names the worker that can receive a copy.
- **The workspace member** grants the app access at Slack. That is the approval: Slack's own page shows the rights, and Connect then keeps the sign-in and copies the user token for `slack`. If you want a second step first, see [Ask before handing over the token](#ask-before-handing-over-the-token).
- **The `slack` worker** reads the copy by reference and uses it to act as the member in that workspace. For example, `slack::search::messages` searches as that person.

Connect asks the secrets worker to let only `connect` and `slack` read the copy. This relies on trusting the other workers on the engine. With iii's stock secrets worker, any worker on the engine can write any secret and add itself as a reader. See [what Connect's declarations hold against](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#services-whoever-runs-the-engine-declares).

## The declaration

Add this entry to the `services` array in the JSON file named by `CONNECT_DESCRIPTIONS_FILE`. Put `store_as` beside `description`, with the entry's `owner` as its only reader, and omit `description.deliver`. Connect reads the file only at startup, so restart Connect after editing it.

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
      "more_scopes": [
        "channels:write",
        "channels:write.invites",
        "channels:write.topic",
        "groups:write",
        "groups:write.invites",
        "groups:write.topic",
        "im:write",
        "im:write.topic",
        "mpim:write",
        "mpim:write.topic",
        "chat:write",
        "reactions:write",
        "pins:write",
        "files:write",
        "bookmarks:read",
        "bookmarks:write",
        "canvases:read",
        "canvases:write",
        "lists:read",
        "lists:write",
        "reminders:read",
        "reminders:write",
        "stars:read",
        "stars:write",
        "todos:read",
        "todos:write",
        "dnd:read",
        "dnd:write",
        "emoji:read",
        "usergroups:read",
        "usergroups:write",
        "users:write",
        "users.profile:write",
        "team:read"
      ],
      "scope_param": "user_scope",
      "scope_separator": ",",
      "token_path": "authed_user",
      "checks_pkce": false
    },
    "identity": { "path": "/api/auth.test", "id": "user_id", "name": "user" },
    "connecting": {
      "app_from": {
        "url": "https://api.slack.com/apps",
        "how": "Pick your workspace, then press Next and Create: everything is filled in. Copy the Client ID and Client Secret from Basic Information into the fields here. Another workspace gets its own app, made the same way.",
        "new_app": {
          "url": "https://api.slack.com/apps",
          "query": {
            "new_app": "1",
            "manifest_json": {
              "display_information": {
                "name": "iii",
                "description": "Uses Slack as you, for iii's slack worker."
              },
              "oauth_config": {
                "redirect_urls": ["{redirect_uri}"],
                "scopes": { "user": "{scopes}" }
              },
              "settings": {
                "org_deploy_enabled": false,
                "socket_mode_enabled": false,
                "token_rotation_enabled": false
              }
            }
          }
        }
      },
      "app_per_account": true
    }
  },
  "store_as": {
    "secret": "SLACK_{PLACE}_USER_TOKEN",
    "readers": ["slack"]
  },
  "acts_as": {
    "read": "slack::config-status",
    "people": "workspaces.*.user.user_id"
  }
}
```

Slack takes user scopes in `user_scope` and returns the user token and granted scopes under `authed_user`. Connect uses `token_path` to read both. Keep `checks_pkce` false for the app below. Slack checks a PKCE verifier only for public clients, so Connect opens this sign-in in a new tab.

### Before anyone signs in

- Check that the person is a member of the workspace, not a guest. Slack lets [neither kind of guest](https://slack.com/help/articles/202518103-Understand-guest-roles-in-Slack) install an app or authorize their account for one; its pages for apps then fail with `user_is_ultra_restricted` for a single-channel guest. See [Guests](#guests).
- Set Connect's `public_url` to the https address your browser reaches the engine at. The link below puts it into the app as its redirect address, and Slack accepts only https there.
- Check the Slack entry in `connect::declared::status` for `outcome: "accepted"`.
- Give each workspace its own `user_token` reference in the `slack` settings. Connect gives each account a number for `{PLACE}` when it first writes a copy: 1 for the first, then the lowest one free. The account keeps it until you remove it, whatever it is called, so these settings stay as they are:

  ```yaml
  default_workspace: main
  workspaces:
    main:
      user_token: secret://SLACK_1_USER_TOKEN
    main-2:
      user_token: secret://SLACK_2_USER_TOKEN
  ```

  `{PLACE}` needs a Connect that knows it; an older one refuses the entry and keeps the copies it has, but no longer renews them. For an entry that has `{ACCOUNT}` today, see [From names to numbers](#from-names-to-numbers).

- Check that the secret names are free. Connect leaves a token stored there by hand untouched and makes no copy; delete that secret first.

## The app, once per workspace

1. In the **Slack** row on the Connections page, choose **Add account** and open the link in the dialog's form. It opens Slack's page for a new app with the manifest above filled in: Connect puts in its redirect address and every scope below.
2. Pick the workspace, then **Next** and **Create**.
3. Copy the **Client ID** and **Client Secret** from **Basic Information** into the form. The secret goes to the secret store with Connect as its reader.

For every other workspace, choose **Add account**. The entry says `app_per_account`, so Connect asks for an app of that workspace's own and never starts with one another account uses. Its form opens Slack's page filled in, too. Continue as above and give the app a name, such as the workspace's. An app works in the workspace it was made in without **Manage Distribution**, so leave that off: Slack gives an unlisted app outside its own workspace [the lowest rate limit and 15 messages a request](https://docs.slack.dev/apis/web-api/rate-limits/) for a channel's history.

An older Connect ignores `new_app` and opens Slack's list of apps. There, choose **Create New App**, **From a manifest**, and write the manifest out: the redirect address the form shows in place of `{redirect_uri}`, and a list of all the scopes below in place of `{scopes}`.

Token rotation stays off: a user token then never expires, and connect uses it until Slack refuses it (`invalid_auth`, `token_revoked`), when the account asks its owner to sign in again.

## Scopes

The app asks for nearly everything a person can do in their workspace, so the worker can do what its member can; what only Slack's admins do is left out. What an agent may do without asking is decided on the engine, not by a smaller sign-in. `scopes` are the reads the row needs:

| Scopes | For |
| --- | --- |
| `search:read` | `slack::search::messages` |
| `channels:read`, `groups:read`, `im:read`, `mpim:read` | `slack::conversations::list`, `::info`, `::members`, `slack::users::conversations` |
| `channels:history`, `groups:history`, `im:history`, `mpim:history` | `slack::conversations::history`, `::replies` |
| `users:read`, `users:read.email`, `users.profile:read` | `slack::users::list`, `::info`, `::lookup-by-email`, `::profile-get` |
| `reactions:read`, `pins:read`, `files:read` | `slack::reactions::get`, `slack::pins::list`, `slack::files::info`, `::list`, `::download` |

`more_scopes` are asked for beside them. Slack asks for all of them at once: whoever approves the app approves the whole list, and where an admin refuses it, nobody there can connect. The row itself works with the reads above, so if you need such a workspace, leave `more_scopes` out of the entry and these scopes out of the app; that then holds for every workspace of the entry:

| Scopes | For |
| --- | --- |
| `chat:write`, `im:write`, `mpim:write` | writing messages, opening DMs and group DMs |
| `channels:write`, `groups:write`, and their `.invites` and `.topic` (`im:write.topic` and `mpim:write.topic` too) | creating, archiving and naming channels, inviting people, topics |
| `reactions:write`, `pins:write`, `bookmarks:read`, `bookmarks:write`, `files:write` | reactions, pins, bookmarks, uploads |
| `canvases:read`, `canvases:write`, `lists:read`, `lists:write` | canvases and lists |
| `reminders:read`, `reminders:write`, `todos:read`, `todos:write`, `stars:read`, `stars:write` | to-dos and saved messages (`todos`); Slack deprecated its `reminders` and `stars` methods in 2023: reminders may not work, and people no longer see what a star saves |
| `dnd:read`, `dnd:write`, `users:write`, `users.profile:write` | Do Not Disturb, presence, status and profile |
| `emoji:read`, `usergroups:read`, `usergroups:write`, `team:read` | custom emoji, user groups, the workspace |

`more_scopes` needs a Connect that knows the field; an older one asks for `scopes` alone. One that doesn't know `app_per_account` starts with an app you have already: choose **Add OAuth app** there yourself. An app made before this list grew needs the new scopes added under **OAuth & Permissions**, **User Token Scopes**. Restart Connect to load a changed declaration. Then, for each workspace, choose **Sign in again** in the account's menu and approve the new permissions at Slack.

## Signing in

1. Open **Connections** in iii's console. In the **Slack** row, choose **Add account**, with the app added as above, and sign in.
2. In the new tab, choose the workspace and consent at Slack. If Slack asks you to request admin approval, wait for approval and connect again.
3. Return to **Connections**. The account shows **Connected**, and `slack` has its token.

If the account shows **Error** and says that iii's Slack doesn't use it, the sign-in is fine and signing in again changes nothing. Usually the `slack` settings don't name this account's secret. Compare them with [Before anyone signs in](#before-anyone-signs-in): with `{PLACE}` the secret has the number Connect gave the account, not its name, the workspace's or the title you gave it with **Rename**. Once they are right, the row changes by itself within about a minute, or at once with **Check now**. Connect finds this out with `acts_as`, which asks `slack` whom it acts as and compares the Slack user ids. It can take some twelve seconds after a sign-in until it is sure. An older Connect ignores the field and shows **Connected**.

If `slack` also has a bot token and its bridge is on: `slack::config-status` checks that token too, and when Slack doesn't confirm it, `slack` forgets who its bot is until a later check succeeds.

For another workspace, choose **Add account** again and give that workspace's own app. With another workspace's app, Slack refuses the sign-in.

`slack` uses `default_workspace` when a call names no workspace, whichever account is active on **Connections**.

## From names to numbers

`SLACK_{ACCOUNT}_USER_TOKEN` makes the secret's name from the account's name. A sign-in can choose that name, and settings that expect `SLACK_MAIN_USER_TOKEN` then never find the token of an account called `work`. To move to `{PLACE}`:

1. Update Connect first, with the entry as it is.
2. In one step, change `secret` in the entry to `SLACK_{PLACE}_USER_TOKEN` and the references in the `slack` settings to `SLACK_1_USER_TOKEN`, `SLACK_2_USER_TOKEN` and so on, then restart Connect and `slack`. Accounts there already get their numbers in the order of their names, `main` before `main-2`.

At its start, Connect writes the token of every connected account signed in on the page under its new name and reads it back; only then does it delete the old one. Nobody signs in to those again. If the write fails, the old one stays and Connect tries again at its next check; until then `slack` looks for a name that isn't there yet, and its calls fail. To go back, put the entry and the settings back together: the tokens move the same way. The row can show **Error** between the two restarts; that ends by itself once `slack` has the new settings.

Some copies are deleted without a new one, as with any change of the name:

- **An account that needs a sign-in** gets its copy with that sign-in, so sign those in before you change the name.
- **An entry with `deliver_on_allow`** needs a new **Allow** for each account, since you allowed the copy under its old name.
- **An account last signed in somewhere other than the Connections page**, or whose copy comes from a delivery allowed before the service was declared, needs a sign-in on that page.

If accounts are called by numbers, such as `1` and `2`, don't go back: each may want the name the other's token has.

## Guests

A guest cannot connect that workspace. What they can ask for:

- **To become a member.** An owner or admin of the workspace [changes the role](https://slack.com/help/articles/218124397-Change-a-members-role) under **People**, the three dots beside the name, **Change account type**, **Regular Member**. Multi-Channel Guest is not enough. A member sees the workspace's public channels too. Then connect it as above: members may install apps without approval [unless an owner turned approval on](https://slack.com/help/articles/222386767-Manage-app-approval-for-your-workspace).
- **Slack Connect, from a workspace where they are a member.** The two workspaces [share a channel](https://slack.com/help/articles/115004151203-Slack-Connect-guide--work-with-external-organizations), which needs a paid plan on both sides, or two people share a direct message, which any plan allows. The person then connects their own workspace here. How a person's token behaves in such a shared conversation has not been tried with this setup.

## Ask before handing over the token

Connect can wait for one more decision before it copies a token: declare `deliver_on_allow` instead of `store_as`.

```json
{
  "deliver_on_allow": {
    "secret": "SLACK_{PLACE}_USER_TOKEN",
    "reader": "slack"
  }
}
```

The account's row then says that nothing uses it until its member chooses **Allow** there and **Allow slack** for exactly that account and those rights. A changed list of rights takes the copy back until they allow it again. It also keeps every other worker from sending requests with this sign-in through `connect::request`, which with `store_as` a worker listed for it in `CONNECT_SENDERS` can do, as with most other services.

It needs [Connect's Allow page](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#every-route-goes-through-the-connections-page): list the member's Tailscale login in `CONNECT_ALLOW_LOGINS`, and set `tailnet_url` if `public_url` is outside the tailnet. `connect::declared::status` then says `deliver: "on_allow"`; an older Connect that does not say it ignores the field and makes no copy.
