# npm

Read the saved state of an npm account in Connect. The worker registers npm with the Connections page and never publishes packages, changes registry settings or reads a token.

## Install

From the repository root, pack both workers and start them on a scratch engine.

```sh
connect_bundle="$(pnpm pack-worker connect)"
npm_bundle="$(pnpm pack-worker npm)"
dir="$(mktemp -d)"
mkdir "$dir/connect" "$dir/npm"
tar -xzf "$connect_bundle" -C "$dir/connect"
tar -xzf "$npm_bundle" -C "$dir/npm"
pnpm engine --with cron --with "$dir/connect" --with "$dir/npm"
```

## Quickstart

Check the account requirement with `pnpm call npm::connections`. Once an account is linked, read its saved status. Omit `account` for the default.

```sh
pnpm call npm::account::status '{"account":"work"}'
```

The result contains the account label, `status`, whether Connect reports a check error (`has_check_error`), and `checked_at` when available. A saved `connected` state can outlast a failed check. It gives no assurance of current access or publishing rights.

## Configuration

This worker has no settings. In Connections, choose npm and link a short-lived [granular access token](https://docs.npmjs.com/creating-and-viewing-access-tokens/) through Connect. Select read-only access to the smallest set of packages. Leave write access and two-factor bypass off. Keep the token in the secret store for Connect alone.

Connect checks the account with [npm's identity request](https://docs.npmjs.com/cli/commands/npm-whoami) at `GET https://registry.npmjs.org/-/whoami` and uses the returned username to identify it. Only the Connect account label appears in the status result. No local npm login, OAuth app or redirect address is needed.

## Functions

| Operation | Function | Where it runs |
| --- | --- | --- |
| Read saved account status | `npm::account::status` | Connect's account lookup, without a registry request |
| Link or replace an account | `connect::accounts::link` | Connections page only |

One read, one setup operation covered by Connect and no writes to npm. If the account is missing, follow the setup link in `AccountNotFound` or specify an available label when there is no default. For `needs_sign_in` or `unchecked`, open Connections to inspect the account.

## Events

Connect reports account changes through `connect::accounts::on-changed`. Select events with `service` equal to `npm`. This worker has no separate events.
