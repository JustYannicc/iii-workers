# signalbox-connect

Connects accounts of outside services by sign-in, keeps them renewed, and sends requests as them. A person clicks **Connect**, signs in at the service and comes back; no token is typed or pasted anywhere, and none ever leaves this worker. Each account has a name, so one service can have several (`personal`, `work`), and the service's functions take the name as their `account` argument.

It is written with Effect and evlog through [`iii-effect`](../../packages/iii-effect). [`signalbox-todoist`](../todoist) is the first service built on it and the example to copy for the next one.

## What a person does

1. Opens `<public_url>/connect`. The page lists every registered service and the accounts connected so far.
2. Types a name for the account, or keeps the suggested one, and presses **Connect Todoist**.
3. Signs in at the service and agrees. The service sends the browser back, and the page says the account is connected.

An agent can hand over the same thing as a link: `connect::accounts::sign-in` returns `<public_url>/connect/start?service=todoist&account=work`. The link holds no secret and does not expire, so it can sit in a message until the person gets to it.

Two rules keep names honest. Signing in again under an existing name must be the same person at the service, so `work` cannot quietly become someone else. And one person cannot be connected under two names: a browser still signed in to the first account would otherwise connect it again as the second. Both are refused with a sentence that says to sign out at the service first.

## Functions

| Function | For |
| --- | --- |
| `connect::services::list` | The services an account can be connected for |
| `connect::accounts::list` | Accounts with their state, never their tokens |
| `connect::accounts::sign-in` | The link a person opens to connect or reconnect |
| `connect::accounts::check`, `connect::accounts::check-all` | Ask the service whether a sign-in still works |
| `connect::accounts::set-default`, `connect::accounts::rename`, `connect::accounts::remove` | Choose the default account, give one another name, forget one |
| `connect::accounts::on-changed` | Event: connected, needs a person, removed. Private: only connect calls it, others observe it |
| `connect::request` | One HTTP request to a service's API as an account |
| `connect::services::register` | A service worker declaring its service |

`connect::pages::*` are the three pages under `/connect`, served through iii's `http` worker, and `connect::tokens::on-store-changed` is how the token store tells connect that a sign-in changed.

**Which account a call means.** The one it names. Without a name: the service's default, which is the first account connected until `connect::accounts::set-default` chooses another. If the default is removed, nothing is promoted: a service with one account left uses it, and one with several fails with `AccountNotFound`, which lists the names.

## Run

```sh
pnpm --filter signalbox-connect dev
pnpm --filter signalbox-todoist dev          # a service to connect
pnpm call connect::services::list
```

It needs iii's `state`, `secrets`, `http` and `cron` workers on the engine.

`public_url` must be the address **a person's browser** reaches the engine's http worker at, because the service sends the browser back to `<public_url>/connect/callback`. The service never calls that address itself, so it may be private: a hostname on a VPN works when it has HTTPS. Left empty, it is the http worker's own address (`http://127.0.0.1:3111`), which only works in a browser on the engine's machine, and the page says so. Most services accept a callback only over HTTPS, or on `localhost` and `127.0.0.1`.

## Settings

| Setting | Default | What it changes |
| --- | --- | --- |
| `public_url` | the http worker's address | Where sign-in links point and where services send people back |
| `app_name` | `Signalbox` | The name on a service's consent page when the worker registers itself there |
| `check_every_hours` | `24` | How often each account is checked against its service |
| `renew_ahead_seconds` | `120` | How long before a token runs out it is renewed |
| `renew_again_seconds` | `10` | After a service could not be reached to renew, how long calls for that account fail at once before it is asked again |
| `sign_in_minutes` | `10` | How long a person has to finish a sign-in |

They are changed in iii while the worker runs, for example `pnpm call configuration::set '{"id":"signalbox-connect","value":{"public_url":"https://engine.example.com"}}'`. A change is picked up without a restart. At start the worker serves nothing until it has read its stored settings once, or for ten seconds if the engine does not answer: a sign-in link built from the default `public_url` would point at the wrong machine.

## How a sign-in stays alive

- **Before a request.** A token within `renew_ahead_seconds` of running out is renewed first, one renewal at a time per account however many calls wait.
- **When a service refuses a token.** A `401` renews the token once and sends the request again. A refused request did nothing, so this is safe for any method.
- **On a schedule.** Each account is checked against its service every `check_every_hours`, which also renews it, so a sign-in that was revoked is found before something needs it.
- **When a service is unreachable.** The sign-in is kept, the call fails with `ServiceUnavailable`, and nobody is asked to do anything. The service is asked once more at once, then not again for `renew_again_seconds`, however many calls are waiting.
- **When a working sign-in comes back.** An account that needs a person is tried again whenever its sign-in changes in the token store. If the service accepts it, the account is connected again by itself. A sign-in in the store with no account behind it, as after the engine's records were lost and the store was restored from a copy, becomes an account again the same way: the stored sign-in names its OAuth client, and the service says who it is.

A service that replaces the refresh token at every renewal will not give a lost one again, so a renewal is never dropped once it has been asked for: nothing can interrupt it between the request and the save, and if the token store will not take the new sign-in, connect keeps using it from memory and offers it to the store on every later call and when it stops.

The store is written only when the refresh token changes, because that is what gets a sign-in going again after a restart. A service that keeps its refresh token (most do) costs the store one write at sign-in and none after; the access token of the hour lives in memory. A service that replaces it (Todoist does) costs one write per renewal.

## What still needs a person

The account becomes `needs_sign_in` with a reason, `connect::accounts::on-changed` is called once, and calls fail with `SignInRequired`, which carries the sign-in link. Signing in again under the same name restores the account; nothing that uses it has to change. This happens when:

- the person removed the app at the service, or the service ended the sign-in (a changed password, a security reset);
- the service refuses a token that was just renewed, or stops allowing it to read the account;
- the answer to a renewal was lost on the way, twice in a row. The service may have replaced the refresh token without the new one arriving. Connect cannot tell, so it asks again later with the one it has; if that one was spent, a service like Todoist ends the sign-in, and the person signs in again. One person being one account keeps that to the one account;
- connect restarted while the token store was refusing a renewed sign-in;
- the service worker changed where the service's API lives. The token is bound to the address it was issued for and is not sent to a new one until the person confirms by signing in;
- the service worker asks for more permissions than the account granted. Connect does not detect this: the service starts refusing those requests, and the person connects again.

## Where things are kept

| What | Where |
| --- | --- |
| Sign-ins (the refresh token, and the access token it came with) | The token store: one value per account, named `connect.<service>.<account>` |
| Accounts, services, the default per service, the OAuth client registered with a service | iii's `state` worker, scopes `connect.*`. No secrets, but each account's name at the service (usually an email address) |
| Sign-ins in progress | Memory, for `sign_in_minutes`. A restart means clicking Connect again |

The token store is one small interface in [`src/token-store.ts`](src/token-store.ts):

| Connect needs | iii's `secrets` worker |
| --- | --- |
| Read the value under a name | `secrets::resolve`, through `iii-effect-adapters/secrets` |
| Write a value only if the stored one is still what was read | `secrets::compare-and-set` |
| Delete a name | `secrets::delete` |
| Be told when a name changed, without the value | `secrets::on-changed` |

Connect is the only consumer of each sign-in. Another store replaces the vault by offering these four.

The worker sets `III_DISABLE_TRACE_PAYLOADS=1` for itself: iii's SDK otherwise copies every function's input and output into traces, which for this worker would be the code a service sends back with a sign-in and everything read from a person's account. Wide events carry the service, the account's name, the method, the path and the status.

## Adding a service

A service is a worker of its own that registers one description with connect and builds its functions on `connect::request`. From [`workers/todoist`](../todoist):

```ts
export const todoist: Service = {
  api: { base_url: "https://api.todoist.com", withhold: ["token"] },
  auth: {
    client: { type: "dynamic" },
    issuer: "https://todoist.com",
    rotating_refresh_tokens: true,
    scopes: ["data:read_write", "data:delete"],
    type: "oauth2",
  },
  id: "todoist",
  identity: { id: "id", name: "email", path: "/api/v1/user" },
  name: "Todoist",
};
```

- `auth.client` is `{ "type": "dynamic" }` when the service lets an app register itself (RFC 7591): nobody creates an OAuth app, and connecting is one click on any engine with an address the service accepts. Otherwise it is `{ "type": "configured", "client_id": "…", "client_secret": "connect-client.<service>" }`: whoever runs the engine registers an app with the service once, with `<public_url>/connect/callback` as its redirect address, stores its secret in the token store under that name (`secrets::set` with `signalbox-connect` as consumer), and everyone on that engine connects with one click. This branch is written and has not yet been run against a real service.
- `auth.issuer` is where the endpoints are discovered (RFC 8414). A service without discovery gives `authorization_endpoint` and `token_endpoint`, and `registration_endpoint` when it registers apps.
- `auth.rotating_refresh_tokens` is `true` when each renewal returns a new refresh token. A renewal that returns none then means the old one is spent, and connect does not use it again.
- `auth.authorization_params` are extra parameters for the consent page, for a service that needs them: Google returns a refresh token only with `access_type=offline` and `prompt=consent`.
- `auth.scopes` are asked for at sign-in. Adding one later means every connected account signs in again.
- `identity` is a `GET` that returns who signed in. It names the account on the page and is the health check.
- `api.base_url` is the only origin the service's tokens are sent to. `api.withhold` names fields removed from every answer, for an API that hands out a credential of its own.

Only OAuth 2 with the authorization-code flow is supported. A service that only offers an API key cannot be connected yet.

Every address in a description must be HTTPS, or `localhost`.

## Trust

Anything connected to the engine can call `connect::request`, and so act as any connected account, and can register or re-register a service. That is the engine's boundary, not this worker's: run it on an engine only trusted workers can reach, and let agents use the service workers' functions, not `connect::request`. Within that, this worker keeps tokens inside itself, stores them with itself as the only reader, sends each to the origin its account signed in for and nowhere else, reads client secrets only from names set aside for them, and lets nobody but itself raise `connect::accounts::on-changed`. "The only reader" is as strong as iii's `secrets` worker makes it. In `secrets` 0.2 the function that grants access does not check who calls it, so any worker on the engine can make itself a reader of a sign-in and take it. Until that changes, treat every connected account as available to everything that can reach the engine, and connect only accounts for which that is acceptable.

## Files

| File | For |
| --- | --- |
| `src/contracts.ts` | Every function's contract, the `Service` and `Account` shapes, the failures. Service workers import it |
| `src/token-store.ts` | The token store interface and its iii `secrets` implementation |
| `src/records.ts`, `src/accounts.ts` | What is kept in `state`, and which account a call means |
| `src/oauth.ts` | Discovery, client registration, the code exchange and renewal, on `oauth4webapi` |
| `src/grant.ts`, `src/credentials.ts` | The sign-in as it is stored, and the one place it is renewed |
| `src/api.ts` | Requests as an account, pinned to the service's origin |
| `src/sign-in.ts`, `src/routes.ts`, `src/pages.ts` | A sign-in from click to saved account, and the pages |
| `src/check.ts` | The scheduled check |
| `tests/` | Sign-in, renewal and revocation against `tests/provider.ts`, a stand-in service with a real OAuth server over HTTP on loopback, with `iii-effect`'s test layer as the engine's state; no engine needed |
