---
name: google-admin
description: >-
  Reads the Google Workspace directory an administrator runs: its users, its groups and who is in each. Use it when a person who administers a Workspace asks who has an account, whether someone is suspended or an admin, or who belongs to a group.
---

# google-admin

This worker reads the directory of a Google Workspace through the Admin SDK's Directory API, as a Google account that administers that Workspace. The account is one a person connected by signing in through `signalbox-connect`, with Google Admin turned on for it; the worker itself holds no token. Google refuses the directory to anyone but an administrator, so only that one account has Admin on.

It needs `signalbox-connect` running on the same engine. It is off by default: it runs only where someone added it, and only the administrator's account turns it on.

## When to Use

- A person asks who has an account in their Workspace, or looks someone up: `google-admin::users::list` with a Directory search (`name:Ada`, `isSuspended=true`, `isAdmin=true`), or `google-admin::users::get` by email address.
- A person asks which groups someone is in: `google-admin::groups::list` with `user`.
- A person asks who is in a group, or who owns it: `google-admin::members::list`, optionally by `roles`.
- A function fails with `ServiceRefused` and 403: the account does not administer a Workspace, or lacks the privilege. Say so; signing in again does not help.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries.

## Boundaries

- It only reads. Creating, suspending or deleting users, changing groups, devices, org units, roles, reports and data transfers are not here.
- It reads the administrator's own Workspace, never another customer's.
- A user's groups (`google-admin::groups::list` with `user`) cannot be searched; give `user` or `query`, not both.
- Lists come in pages: pass `next_page_token` back as `page_token` until it is null.

## Functions

- `google-admin::users::list` — the Workspace's users, optionally matching a Directory search.
- `google-admin::users::get` — one user by id or email address: name, admin, suspended, org unit, last sign-in.
- `google-admin::groups::list` — the Workspace's groups, or one user's groups.
- `google-admin::groups::get` — one group by id or email address, with how many direct members it has.
- `google-admin::members::list` — a group's members with their role and kind.
