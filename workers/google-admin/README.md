# google-admin

A Google Workspace's directory as functions on the engine: users, groups and their members, read only, for the Google account that administers the Workspace, connected through [`signalbox-connect`](../connect).

Google Admin is a service of the Google suite. It is **off by default** where it matters most: the worker runs only where someone adds it. Google gives its scopes only to a Workspace administrator, so turn it on for that one account and no other. While the worker runs, connect's sign-in page ticks it with every other Google service, so untick **Google Admin** when connecting any other account; connect has no opt-in service yet. The worker holds no token and has no settings.

iii has no layer for a Workspace directory (no stock worker manages users or groups), so this is a service of its own.

## Connect an account

Whoever runs the engine has set up the Google OAuth app (connect's README, "Setting up a suite that needs an OAuth app") with the **Admin SDK API** enabled. Then the administrator opens `<public_url>/connect` and, on their Google account, presses **Turn on Google Admin**, or:

```sh
pnpm call connect::accounts::sign-in '{"service":"google-admin","account":"<the admin account>"}'
```

Scopes it asks for:

| Scope | For |
| --- | --- |
| `https://www.googleapis.com/auth/admin.directory.user.readonly` | users |
| `https://www.googleapis.com/auth/admin.directory.group.readonly` | groups and their members |

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it. Every function reads.

| Function | Does |
| --- | --- |
| `google-admin::users::list` | The Workspace's users by first name, optionally matching a [Directory search](https://developers.google.com/workspace/admin/directory/v1/guides/search-users) |
| `google-admin::users::get` | One user by id or email address |
| `google-admin::groups::list` | The Workspace's groups, or the groups one user belongs to (not both with a search) |
| `google-admin::groups::get` | One group by id or email address |
| `google-admin::members::list` | A group's members, their role (owner, manager, member) and kind (user, group) |

```sh
pnpm --filter signalbox-connect dev
pnpm --filter google-admin dev
pnpm call google-admin::users::list '{"query":"isSuspended=true"}'
pnpm call google-admin::members::list '{"group":"sales@example.com"}'
```

## What is not here

Signalbox's Google Admin app had 139 tools generated from the Directory, Reports and Data Transfer APIs. They are not carried over: no generated tools are, and each comes back only when someone writes it here. Nothing here changes the directory: a function that does would need broader scopes, so the administrator would sign in again.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Admin is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Google refused, such as 403 for an account that does not administer a Workspace, or 404 for an unknown user | Read its `reason` |
| `UnexpectedAnswer` | Google answered with something this worker cannot read | Report it |

This worker's wide event carries how many users, groups or members came back, never who. Connect's own event for the same call records the request's path, which for `google-admin::users::get`, `google-admin::groups::get` and `google-admin::members::list` holds the key it was given, often an email address.

## Permissions

Nothing here changes the directory, but every function reads a whole Workspace's people, so none is open to agents without approval until a rule decides what an agent may read unattended.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Google Admin in the Google suite: its address and scopes |
| `src/contracts.ts` | The functions' contracts and the shapes of a user, a group and a member |
| `src/directory.ts` | The handlers |
| `tests/` | The handlers against a stand-in for connect |
| `live/fake.ts` | A fake Directory API for proving the worker on a local engine (see [`google-suite`](../../packages/google-suite/README.md#proving-a-google-worker-without-a-google-account)) |
