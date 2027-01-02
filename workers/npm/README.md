# npm

npm's registry as functions on the engine, for any npm account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect): publish a package, move its tags, deprecate a version, and read what is there. Everything other people would see runs only after a person approves exactly that call. The worker never holds the token.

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

Check the account requirement with `pnpm call npm::connections`. Once an account is connected, list its packages.

```sh
pnpm call npm::packages::list
```

To publish, pack the package, put the file into iii's [`storage`](https://github.com/iii-hq/workers/tree/main/storage) worker, and name it with the integrity `npm pack` printed:

```sh
npm pack --json   # filename and integrity
```

```json
{
  "package": "@scope/name",
  "version": "1.4.0",
  "tag": "latest",
  "access": "public",
  "file": { "bucket": "files", "key": "scope-name-1.4.0.tgz" },
  "integrity": "sha512-…"
}
```

`npm::packages::publish` takes that, waits for the person's approval, checks that the file is exactly the one approved, and sends it as `npm publish <file>` would. It reads the file in memory, builds nothing and runs none of the package's scripts. It refuses an archive that npm could read differently from this worker (links, untidy paths, a second `package.json`, data after its end), a `package.json` above 256 KiB, a readme above 1 MiB, and one that unpacks to more than 100 MiB or 50,000 files. Unlike npm it does not add `gitHead`, contributors from an `AUTHORS` file, or man pages from `directories.man` to what the registry shows. It cannot add a provenance statement either, which npm makes only in a CI run, so `publishConfig.provenance` has no effect here.

`access` counts for the whole package: npm opens or closes an existing package, its older versions included. Leave it out to keep an existing package as it is.

## Configuration

This worker has no settings. Package files are read from one bucket: `files`, or the one `NPM_BUCKET` names in its environment. Any other is refused before storage is asked.

On the **Connections** page, choose **npm** and paste a [granular access token](https://docs.npmjs.com/creating-and-viewing-access-tokens/):

- **Bypass two-factor authentication** ticked. Without it npm asks for a code on every publish, and `npm::packages::publish` answers `ServiceRefused` with status 401.
- **Read and write (publish and stage)** for **All Packages**.
- An expiration of **90 days**, the longest npm allows for a token that writes.

npm lets only the person make the next token, with their own two-factor code, so it cannot be renewed by a worker. npm also plans to [end direct publishing with such tokens](https://blog.github.com/changelog/2026-12-14-npm-ending-bypass-2fa-direct-publishing-feb-28-2027-whats-next-ga/) on 28 February 2027 and to expire every one of them that day, whatever its own expiration. After that a new token with **Read and write (stage only)** can stage a release (`npm::packages::stage`), which a maintainer releases on npmjs.com, and [trusted publishing](https://docs.npmjs.com/trusted-publishers/) publishes from a CI workflow with no token.

Connect checks the account with `GET https://registry.npmjs.org/-/whoami` and names it by the username npm answers.

## Functions

A write refuses a call with a field it does not take, names the field (`it takes no field …`) and does nothing.

Every function takes `account`, the name of a connected npm account, and uses the default account without it.

| Function | Does | Approval |
| --- | --- | --- |
| `npm::account::status` | The saved state of the account, without asking npm | no |
| `npm::packages::list` | The packages the account can reach, `write` or `read` | no |
| `npm::packages::get` | A package's tags and newest versions | no |
| `npm::packages::publish` | Publishes a `.tgz` of at most 10 MiB from storage | each call |
| `npm::packages::stage` | Hands npm a version that a maintainer releases with their two-factor code | each call |
| `npm::packages::deprecate` | Marks a version deprecated, or lifts that with an empty message | each call |
| `npm::tags::set` | Points a tag at a published version | each call |
| `npm::tags::remove` | Removes a tag other than `latest` | each call |

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `PackageRefused` | The file is in another bucket than the one package files are read from, is not the package, version or integrity the call names, or its `package.json` forbids it. Nothing was sent | Pack again and name the new file |
| `NeedsPersonApproval` | No person approved exactly this call | Ask again with the arguments the person should approve |
| `ServiceRefused` | npm said no: 401 on a write is a token without the bypass, 403 on a list means the key may lack permission to list packages, 403 on a write means a version that exists or a package the token may not write, `E_STAGE_REQUIRED` a token that may only stage | Make a new token, raise the version, or stage it |
| `ServiceUnavailable` | npm or connect did not answer. The version may be out | Read `npm::packages::get` first |
| `AccountNotFound`, `SignInRequired` | No account by that name, or npm refused the token | A person opens its `sign_in_url` |

## Permissions

Reading is open to agents. Put the five functions that write in the deployment's approval-gate `always_ask`: their handlers run only on the receipt the gate keeps for a person's allow of exactly those arguments, once ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)). The person reads one line of 256 characters: the package, its version, the tag and the account always stand in it, a long deprecation message is cut with its length, and a call whose names have no room is refused.

## Events

Connect reports account changes through `connect::accounts::on-changed`. Select events with `service` equal to `npm`. This worker has no separate events.
