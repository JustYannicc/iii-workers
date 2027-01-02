---
name: npm
description: >-
  Publishes packages to npm, moves their tags, deprecates versions and reads what is on the registry, for any connected npm account. Use it when a person asks to release a package, fix which version people install, or check what is published.
---

# npm

This worker turns npm's registry into functions. Each acts as one npm account that a person connected on the Connections page; the worker holds no token. Whatever other people would see runs only after the person approves exactly that call.

It needs `connect` and iii's `storage` worker on the same engine.

## When to Use

- A person asks to publish a package: run `npm pack --json` in its folder, put the `.tgz` into storage with `storage::presignUrl`, then call `npm::packages::publish` with the `integrity` that `npm pack` printed. For a new scoped package everyone should get, pass `access: "public"`; leave `access` out for an existing one, since npm applies it to all its versions.
- A publish ends in `ServiceUnavailable`, or in a `ServiceRefused` whose reason says that nobody can tell (a server error): read `npm::packages::get` before trying again; the version may be out already.
- People get the wrong version: `npm::tags::set` moves `latest` to another published version.
- A version is broken: `npm::packages::deprecate` it with a message that names the one to use.
- A person asks what they have on npm: `npm::packages::list`, then `npm::packages::get`.

## Boundaries

- Never publish unless the person asked for this release. A version number can never be used twice.
- `ServiceRefused` with status 401 on a write: the token was made without Bypass two-factor authentication. The person makes a new one from npm's row on Connections. With code `E_STAGE_REQUIRED` the token may only stage: use `npm::packages::stage`.
- `NeedsPersonApproval` says why in `reason`: `not_allowed`, `allow_used` and `arguments_changed` mean ask again with the arguments the person should approve.
- It cannot delete a version, change who maintains a package or make tokens; npm asks the person's own two-factor code for the last two. Never ask for a token or a code in a chat.
- For `AccountNotFound` or `SignInRequired`, give the person its `sign_in_url`.
- A write refuses a call with a field it does not take ("it takes no field …") and does nothing: correct the name and call again.

## Functions

- `npm::account::status` — whether the saved account needs attention, without asking npm.
- `npm::packages::list` — the packages the account can reach, and whether it may publish each. A 403 can mean the key lacks permission to list packages.
- `npm::packages::get` — a package's tags and newest versions.
- `npm::packages::publish` — publishes a `.tgz` from storage as one version under a tag.
- `npm::packages::stage` — hands npm a version that a maintainer releases on npmjs.com.
- `npm::packages::deprecate` — marks a version deprecated with a message; an empty one lifts it.
- `npm::tags::set` — points a tag at a published version.
- `npm::tags::remove` — removes a tag other than `latest`.
