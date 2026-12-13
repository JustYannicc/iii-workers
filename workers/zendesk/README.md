# zendesk

Zendesk Support as functions on the engine, for any Zendesk account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect): tickets and their conversations, views, search, people, fields, macros, files, and the account's own credentials. What a person does in Zendesk's agent workspace and Admin Center, an agent can do here, as that person and within their role. What the Support API does not carry has a function too, which refuses with `NotOffered` and names its route. The worker holds no token: every account has its own subdomain (`acme.zendesk.com`), connect keeps it with the account, and sends that account's token there and nowhere else.

## Install

```sh
iii call compose::add worker=zendesk worker=connect
```

## Quickstart

With an account connected (below):

```sh
iii call zendesk::views::list
# { "complete": true, "views": [ { "id": 50, "personal": false, "title": "Open tickets" }, … ] }

iii call zendesk::views::tickets id=50
# { "next": null, "tickets": [ { "id": 7, "subject": "Printer jam", "status": "open", "link": "https://acme.zendesk.com/agent/tickets/7", … } ] }

iii call zendesk::comments::create ticket_id=7 public=false body='Looking into it.' status=pending
# { "id": 7, "status": "pending", … }   (a write: it waits for approval)
```

## Configuration

Entry `zendesk` in iii's configuration worker:

| Setting | Default | What it changes |
| --- | --- | --- |
| `pageSize` | `25` | How many tickets, comments or search results a page holds when the caller does not say (at most 100) |

```json
{ "id": "zendesk", "value": { "pageSize": 50 } }
```

Accounts are connected through `connect`. Zendesk lets no app register itself, so an OAuth client is made once per Zendesk account by one of its admins, and given to connect by whoever runs the engine:

1. **In Zendesk** (an admin): Admin Center → Apps and integrations → APIs → OAuth Clients → Add OAuth client. Name it (people see it on the consent page), give it a unique identifier (the client id), kind **Confidential**, and the redirect address `connect::clients::list` shows (`<public_url>/connect/callback`). Copy the secret it shows once. If the account limits a client's scopes, allow `read` and `write`.
2. **On the engine**: put the secret in the secret store for `connect`, and give connect the client for that subdomain:

   ```sh
   iii call secrets::set name=ZENDESK_CLIENT_SECRET value=… consumers='["connect"]'
   iii call connect::clients::set service=zendesk client_id=<identifier> client_secret=secret://ZENDESK_CLIENT_SECRET site=acme
   ```

3. **The person**: opens `<public_url>/connect`, types the subdomain, names the account and presses **Connect Zendesk**, then signs in at Zendesk and allows it. An agent hands over the same thing as a link: `connect::accounts::sign-in` with `service=zendesk site=acme`.

The sign-in asks for `read` and `write` and not `impersonate`: the token acts as the person who signed in, with their role. Refresh tokens rotate and lapse after 30 days unused by Zendesk's default; connect checks every account daily, which renews it. A Marketplace global OAuth client works at every subdomain and is given to connect the same way, once per subdomain.

Zendesk answers a token request with `201 Created`, which connect takes like any 2xx.

## Functions

Every function takes `account`, the name of a connected Zendesk account, and uses the default account without it. Reads are `readOnly` and open to agents; the rest act in the person's name and wait for approval.

| Function | Does | Writes |
| --- | --- | --- |
| `zendesk::me::get` | The connected person's own Zendesk user and role |  |
| `zendesk::tickets::list` | The tickets the person can see, by cursor; archived ones only through `zendesk::search` |  |
| `zendesk::tickets::get` | One ticket with every field a person sees, and its `link` |  |
| `zendesk::tickets::create` | Open a ticket, for the person or a requester by user id or email | yes |
| `zendesk::tickets::update` | Status, priority, type, assignee, group, tags, subject, due date, custom fields; `updated_at` refuses a stale change | yes |
| `zendesk::comments::list` | A ticket's conversation, replies and internal notes, with their files |  |
| `zendesk::comments::create` | A reply the requester gets by email, or an internal note, with a status and files | yes |
| `zendesk::attachments::download` | One file from a comment, as base64 |  |
| `zendesk::uploads::create` | Upload a file for the next comment | yes |
| `zendesk::search` | Zendesk's search syntax across tickets, users, organizations and groups |  |
| `zendesk::views::list` | The person's active views; `complete` is false past 2000 |  |
| `zendesk::views::tickets` | The tickets in one view, in its order |  |
| `zendesk::users::get` | One user: contact details, role, organization, agents' notes |  |
| `zendesk::ticket-fields::list` | The ticket fields and the choices of their drop-downs |  |
| `zendesk::macros::list` | The macros the person can use |  |
| `zendesk::macros::apply` | Apply a macro and save the ticket, refused if it changed meanwhile | yes |
| `zendesk::api::read` | Any other GET of the Support API v2 |  |
| `zendesk::api::write` | Any other POST, PUT, PATCH or DELETE of the Support API v2 | yes |
| `zendesk::api-tokens::list`, `zendesk::oauth-clients::list`, `zendesk::oauth-tokens::list` | The account's API tokens, OAuth clients and the sign-ins they hold (the person's own, or every user's with `all` for admins), never a token or secret |  |
| `zendesk::api-tokens::update`, `zendesk::oauth-clients::update` | Describe, turn off or on, rename, change where a client sends people back | yes |
| `zendesk::api-tokens::delete`, `zendesk::oauth-clients::delete`, `zendesk::oauth-tokens::revoke` | Remove one (an API token is turned off first, as Zendesk requires). Removing the client or sign-in connect itself uses ends this account's connection | yes |

The typed functions cover what an agent does every day. The Support API has 693 operations; `zendesk::api::read` and `zendesk::api::write` reach the rest with the path from [Zendesk's API reference](https://developer.zendesk.com/api-reference/), under `/api/v2` of the account's own subdomain only, and answer Zendesk's JSON as it is. The path goes to Zendesk as it was given, while connect's span and failures record it as `/api/v2/<raw path>`.

No credential passes through either:

- Paths of Zendesk's own credentials (`api_tokens`, `oauth`, `signing_secret`) refuse with `NotOffered`, reading or writing; the typed credential functions cover them and never return one.
- A write to a `password` path refuses, and so does a write whose body holds a credential at any depth: `password`, `token`, `secret`, `api_token`, `access_token`, `refresh_token`, `client_secret`, `shared_secret`, `private_key`, `signing_secret`, or a webhook's `authentication` with its `data`. Creating a user with a password, an HTTP target with one, or a webhook with a bearer token is therefore refused; a credential reaches Zendesk only by `secret://` reference, which waits on connect.
- Connect blanks credentials in every answer: `secret`, `full_token`, `refresh_token`, `access_token`, `client_secret`, `shared_secret` and `private_key` everywhere; `token` from API and OAuth tokens; `token`, `password` and `api_token` from targets; `raw_request` from target failures; a webhook's `authentication.data`. An upload's `token`, which is not a credential, stays.

Zendesk ended API tokens: none can be created since 2026-10-27, and every remaining one is turned off on 2027-04-30, when the `zendesk::api-tokens::*` calls stop working. OAuth clients do what tokens did.

These refuse with `NotOffered` (`capability`, `route`, and `why`: `not_in_api`, `needs_connect`, `other_api` or `not_possible`), send nothing, and keep the contract they will have once their route is built:

| Function | Route |
| --- | --- |
| `zendesk::reports::get` | Explore has no reporting API: the stock `browser` worker reading the dashboard, or a scheduled export by email |
| `zendesk::billing::get` | The stock `browser` worker on Admin Center's billing page |
| `zendesk::conversations::list`, `zendesk::conversations::reply` | Messaging and live chat are the Sunshine Conversations API, its own host and key: a second service on connect |
| `zendesk::tickets::viewers` | Who else has a ticket open: the stock `browser` worker reading the agent workspace's collision notice |
| `zendesk::apps::read` | A Marketplace app's sidebar panel: the stock `browser` worker |
| `zendesk::oauth-clients::create`, `zendesk::oauth-clients::new-secret`, `zendesk::webhooks::signing-secret` | Connect putting the new credential straight into the secret store and returning only `secret://NAME` |
| `zendesk::me::password::change` | Connect reading the new password from the secret store into the request itself |
| `zendesk::calls::place`, `zendesk::me::two-factor::set-up`, `zendesk::api-tokens::create` | Not possible: a call is audio in the person's browser or phone; a second factor is their own device; Zendesk no longer creates API tokens |

## Zendesk's own MCP server

Zendesk runs an MCP server of its own, through Zendesk Bridge, at `https://<subdomain>.zendesk.com/mcp`: over 400 tools for tickets, messaging, knowledge and users, each under the signed-in person's permissions. Where an account has it, it comes in through iii's [`mcp-client`](https://github.com/iii-hq/workers/tree/main/mcp-client) as `mcp::zendesk-<account>::<tool>` ([docs/mcp-servers.md](https://github.com/JustYannicc/iii-workers/blob/main/docs/mcp-servers.md)). This worker is for what that server does not offer today:

- **It is in early access** (since 2026-11-10): an account enrolls in Admin Center, and an admin creates a connection for each external agent and chooses its tools and groups. An account that has not done so has no server; this worker needs only an OAuth client.
- **During early access it blocks destructive actions, bulk exports and changes to admin settings.** Deleting and restoring tickets, merging, bulk edits, triggers, automations, SLAs, fields, forms, webhooks, targets, API tokens and OAuth clients are here (`zendesk::api::write`, `zendesk::api-tokens::*`, `zendesk::oauth-*`).
- **Answers shaped and stripped of credentials**, and typed contracts an agent can read before calling.
- **Accounts kept apart through connect**, each at its own subdomain, with the same accounts and labels every other service worker uses.

When the server leaves early access, what it offers that this worker repeats moves to `mcp-client`, and this worker keeps the rest.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Zendesk account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | Zendesk ended the sign-in, or the account lacks a scope | A person signs in again at the link it carries |
| `ServiceUnavailable` | Zendesk or connect could not be reached | Try again later |
| `ServiceRefused` | Zendesk answered with an error: 403 for what the role does not allow, 404, 409 for a ticket changed meanwhile, 422 for a value Zendesk will not take, 429 for its rate limit | Read its `reason` and `status` |
| `UnexpectedAnswer` | Zendesk answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `NotOffered` | The capability's route is not built, or cannot be | Its `route` says which way it goes |

## Permissions

Reads, including `zendesk::api::read` and the credential lists, are open to agents in `iii-permissions.yaml`; everything that writes needs approval, and `zendesk::on-config-change` is denied to agents. A test holds the file to the contracts' `readOnly` marks.

## Proving it without a Zendesk

`live/fake-zendesk.ts` is a stand-in Zendesk with two accounts on two loopback ports, each its own subdomain with its own tickets, agent and sign-ins: OAuth with PKCE and a client secret, rotating refresh tokens, and the Support API calls this worker makes, shaped as Zendesk documents them. It proves the wiring (sites, sign-in, renewal, every function through engine and connect), not that Zendesk takes each request as written: that waits for a real account.

`live/prove.ts` registers the service with connect at `http://localhost:{site}` (the one plain-HTTP address connect takes, the port being the site) and gives connect the stand-in's client for each site in turn. It signs the first account in by calling connect's pages as the http worker would, calls every function as it, then signs in the second and checks it sees only its own Zendesk. Afterwards it removes the accounts, the client and the secret, and registers the worker's real description again. It refuses to run on an engine that already has a Zendesk client or account, because it replaces both while it runs. The worker's settings entry stays. Only a service id's owner may register it, so run it on a scratch engine whose connect has `CONNECT_SERVICE_OWNERS={"zendesk":"zendesk-proof"}` in its environment, and restart the zendesk worker once that is gone.

```sh
export FAKE_ZENDESK_CLIENT_SECRET=$(openssl rand -hex 16)
node workers/zendesk/live/fake-zendesk.ts 39411 39412 --short-tokens
pnpm --filter connect dev    # connect first, then the worker
pnpm --filter zendesk dev
III_DISABLE_TRACE_PAYLOADS=1 node --env-file-if-exists=.env workers/zendesk/live/prove.ts 39411 39412
```

The stand-in answers token requests with `201`, as Zendesk does. `--short-tokens` makes access tokens last a minute, less than connect renews ahead of, so every call renews and the rotating refresh token is used again and again.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Zendesk signs people in, where its API is, whose a token is |
| `src/contracts.ts`, `src/shapes.ts`, `src/credential-contracts.ts`, `src/planned-contracts.ts` | The functions' contracts and what they return |
| `src/not-offered.ts` | `NotOffered`, and the shape of a function whose route is not built |
| `src/raw.ts` | Zendesk's answers as read, and how they become the shapes |
| `src/paging.ts` | Zendesk's two kinds of paging: by cursor for tickets and comments, by page number for configuration |
| `src/tickets.ts`, `src/conversation.ts`, `src/workspace.ts`, `src/macros.ts`, `src/api.ts`, `src/credentials.ts` | The handlers |
| `src/planned.ts` | The refusals, each with its route |
| `src/settings.ts` | The settings |
| `tests/` | The handlers against a stand-in for connect that answers as Zendesk does |
| `live/` | The stand-in Zendesk and the proof through a real engine |
