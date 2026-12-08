# sample-service

Sample Service's items as functions on the engine, for any Sample Service account connected through [`signalbox-connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

This is the template `pnpm new-service` copies: a service that takes an API key, with one function.

The worker holds no key and has no settings. It tells connect how Sample Service is reached, and sends every request through `connect::request`, which adds the account's key.

## Install

```sh
iii call compose::add worker=sample-service worker=signalbox-connect
```

## Quickstart

With an account connected (below):

```sh
iii call sample-service::items::list limit=5
# { "items": [ … ] }
```

## Configuration

No settings: Sample Service accounts are connected through `signalbox-connect`. With both workers running, put the key in the engine's secret store and allow `signalbox-connect` to read it. Then open `<public_url>/connect`, give the account a name and the key's place, such as `secret://SAMPLE_SERVICE_KEY`, and press **Link Sample Service key**. The key itself is never typed on the page or into a chat.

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
