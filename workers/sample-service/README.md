# sample-service

Sample Service's items as functions on the engine, for any Sample Service account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

This is the template `pnpm new-service` copies: a service that takes an API key, with one function.

The worker holds no key and has no settings. It tells connect how Sample Service is reached, and sends every request through `connect::request`, which adds the account's key.

## Install

```sh
iii call compose::add worker=sample-service worker=connect
```

## Quickstart

With an account connected (below):

```sh
iii call sample-service::items::list limit=5
# { "items": [ … ] }
```

## Configuration

No settings: Sample Service accounts are connected through `connect`. With both workers running, put the key in the engine's secret store and allow `connect` to read it. Then open `<public_url>/connect`, give the account a name and the key's place, such as `secret://SAMPLE_SERVICE_KEY`, and press **Link Sample Service key**. The key itself is never typed on the page or into a chat.

An agent can link one the same way:

```sh
iii call connect::accounts::link service=sample-service secret=secret://SAMPLE_SERVICE_KEY
```

## Functions

Every function takes `account`, the name of a connected Sample Service account, and uses the default account without it.

| Function                      | Does                |
| ----------------------------- | ------------------- |
| `sample-service::items::list` | The account's items |

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Sample Service account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | Sample Service refused the key, or the key is gone from the secret store | A person links a working key |
| `ServiceUnavailable` | Sample Service or connect could not be reached | Try again later |
| `ServiceRefused` | Sample Service answered with an error | Read its `reason` |
| `UnexpectedAnswer` | Sample Service answered with something this worker cannot read | For a change, look before sending it again: it may have happened |

## Permissions

`sample-service::items::list` only reads, so agents may call it without approval.

## Files

| File               | For                                               |
| ------------------ | ------------------------------------------------- |
| `src/service.ts`   | How Sample Service is reached and whose a key is  |
| `src/contracts.ts` | The functions' contracts and the shape of an item |
| `src/functions.ts` | The handlers                                      |
| `tests/`           | The handlers against a stand-in for connect       |

## What this template shows

`pnpm new-service` copies this folder and drops this section. Each line is a convention in [AGENTS.md](https://github.com/JustYannicc/iii-workers/blob/main/AGENTS.md) for a service worker, and where the template shows it; `pnpm check:worker` holds the ones a script can judge. A pull request that changes a convention changes this template, this list and the check with it.

| Convention | Where |
| --- | --- |
| A service described once for connect: its address, how it signs in, whose a key is | `src/service.ts` |
| A secret by reference: a person picks the key's `secret://` place on connect's page; no key is ever pasted or held here | `src/service.ts`, Configuration above |
| One request through connect per function, decoded with the contract's schema | `src/functions.ts` |
| Numbers as `Schema.Int` with bounds, an optional `account` that defaults | `src/contracts.ts` |
| Typed failures shared with connect (`ServiceRefused`, …) | `src/contracts.ts` |
| `defineFunction` from `iii-effect/contract`, which needs no Node | `src/contracts.ts` |
| No console page: a service worker's contracts reach Node through `connect/service`, so a page cannot import them; `workers/greeter` shows a page | — |
| What the function learned on the wide event, beside the account connect's kit records | `src/functions.ts` |
| Trace payloads off: a person's data stays out of the engine's traces | `src/index.ts` |
| Tests against `connect/testing`, the stand-in connect exports on purpose as its `testing` entry: what is sent, what comes back | `tests/functions.test.ts` |
| Permissions: reads allowed, writes left to approval | `iii-permissions.yaml` |
| A skill in iii's layout, and a README that is a registry page | `skills/SKILL.md`, this file |
