# zendesk

Zendesk Support as functions on the engine: tickets, their conversations, views, search, people, macros and files, for any Zendesk account connected through [`signalbox-connect`](../connect). What a person does in Zendesk's agent workspace, an agent can do here, as that person and within their role.

The worker holds no token. It tells connect how Zendesk signs people in and where its API lives, and sends every request through `connect::request`, which adds the account's token. Every Zendesk account has its own subdomain (`acme.zendesk.com`); connect asks for it when the account is connected, keeps it with the account, and sends that account's token to that subdomain and nowhere else.

## Connect an account

Zendesk lets no app register itself, so an OAuth client is made once per Zendesk account, by one of its admins, and given to connect by whoever runs the engine:

1. **In Zendesk** (an admin): Admin Center → Apps and integrations → APIs → OAuth Clients → Add OAuth client. Name it (people see it on the consent page), give it a unique identifier (this is the client id), kind **Confidential**, and the redirect address `connect::clients::list` shows (`<public_url>/connect/callback`). Save, and copy the secret it shows once. If the account limits a client's scopes, allow `read` and `write`.
2. **On the engine**: put the secret in the secret store for `signalbox-connect`, then give connect the client for that subdomain:

   ```sh
   pnpm call secrets::set '{"name":"ZENDESK_CLIENT_SECRET","value":"…","consumers":["signalbox-connect"]}'
   pnpm call connect::clients::set '{"service":"zendesk","client_id":"<identifier>","client_secret":"secret://ZENDESK_CLIENT_SECRET","site":"acme"}'
   ```

3. **The person**: opens `<public_url>/connect`, types the subdomain, names the account and presses **Connect Zendesk**, then signs in at Zendesk and allows it. An agent can hand over the same thing as a link: `connect::accounts::sign-in` with `{"service":"zendesk","site":"acme"}`.

The sign-in asks for Zendesk's `read` and `write` scopes and no more, not `impersonate`: the token acts as the person who signed in, with their role. Refresh tokens rotate and, by Zendesk's default, lapse after 30 days unused; connect checks every account daily, which renews it.

A global OAuth client, which Zendesk grants to Marketplace apps and which works at every subdomain, is given to connect the same way, once per subdomain.

## Functions

Every function takes `account`, the name of a connected Zendesk account, and uses the default account without it.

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
| `zendesk::views::list` | The person's active views; `complete` is false if there were more than 2000 |  |
| `zendesk::views::tickets` | The tickets in one view, in its order |  |
| `zendesk::users::get` | One user: contact details, role, organization, agents' notes |  |
| `zendesk::ticket-fields::list` | The account's ticket fields and the choices of their drop-downs (custom ticket statuses not among them) |  |
| `zendesk::macros::list` | The macros the person can use |  |
| `zendesk::macros::apply` | Apply a macro and save the ticket, refused if it changed meanwhile | yes |
| `zendesk::api::read` | Any other GET of the Support API v2 |  |
| `zendesk::api::write` | Any other POST, PUT, PATCH or DELETE of the Support API v2 | yes |

The typed functions cover what an agent does every day. The Support API has 693 operations (triggers, automations, SLA policies, organizations, groups, custom objects and more); `zendesk::api::read` and `zendesk::api::write` reach every one of them now, with the path from [Zendesk's API reference](https://developer.zendesk.com/api-reference/), under `/api/v2` of the account's own subdomain only. Their answer is Zendesk's JSON as it is, untyped.

```sh
pnpm --filter signalbox-connect dev
pnpm --filter zendesk dev
pnpm call zendesk::views::list '{"account":"work"}'
```

## Settings

| Setting | Default | What it changes |
| --- | --- | --- |
| `pageSize` | `25` | How many tickets, comments or search results a page holds when the caller does not say (at most 100) |

Changed in iii while the worker runs: `pnpm call configuration::set '{"id":"zendesk","value":{"pageSize":50}}'`.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Zendesk account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | Zendesk ended the sign-in, or the account lacks a scope | A person signs in again at the link it carries |
| `ServiceUnavailable` | Zendesk or connect could not be reached | Try again later |
| `ServiceRefused` | Zendesk answered with an error: 403 for what the role does not allow, 404, 409 for a ticket changed meanwhile, 422 for a value Zendesk will not take, 429 for its rate limit | Read its `reason` and `status` |
| `UnexpectedAnswer` | Zendesk answered with something this worker cannot read | For a change, look before sending it again: it may have happened |

## Permissions

Reads, including `zendesk::api::read`, are open to agents in `iii-permissions.yaml`; everything that writes needs approval, and `zendesk::on-config-change` is denied to agents.

## Proving it without a Zendesk

`live/fake-zendesk.ts` is a stand-in Zendesk with two accounts on two loopback ports, each its own subdomain with its own tickets, agent and sign-ins: OAuth with PKCE and a client secret, rotating refresh tokens, and the Support API calls this worker makes, shaped as Zendesk documents them. It proves the wiring (sites, sign-in, renewal, every function through engine and connect), not that Zendesk takes each request as written: that waits for a real account.

`live/prove.ts` registers the service with connect at `http://localhost:{site}` (the one plain-HTTP address connect takes, the port being the site) and gives connect the stand-in's client for each site in turn. It signs the first account in by calling connect's pages as the http worker would, calls every function as it, then signs in the second and checks it sees only its own Zendesk. Afterwards it removes the accounts, the client and the secret, and registers the worker's real description again. It refuses to run on an engine that already has a Zendesk client or account, because it replaces both while it runs. The worker's settings entry stays.

```sh
export FAKE_ZENDESK_CLIENT_SECRET=$(openssl rand -hex 16)
node workers/zendesk/live/fake-zendesk.ts 39411 39412 --answer-200 --short-tokens
pnpm --filter signalbox-connect dev    # connect first, then the worker
pnpm --filter zendesk dev
III_DISABLE_TRACE_PAYLOADS=1 node --env-file-if-exists=.env workers/zendesk/live/prove.ts 39411 39412
```

Zendesk answers a token request with `201 Created`; the stand-in does too unless started with `--answer-200`. Connect takes only `200` from a token endpoint today, so without the flag the sign-in fails as it would against Zendesk. `--short-tokens` makes access tokens last a minute, less than connect renews ahead of, so every call renews and the rotating refresh token is used again and again.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Zendesk signs people in, where its API is, whose a token is |
| `src/contracts.ts`, `src/shapes.ts` | The functions' contracts and what they return |
| `src/raw.ts` | Zendesk's answers as read, and how they become the shapes |
| `src/paging.ts` | Zendesk's two kinds of paging: by cursor for tickets and comments, by page number for configuration |
| `src/tickets.ts`, `src/conversation.ts`, `src/workspace.ts`, `src/macros.ts`, `src/api.ts` | The handlers |
| `src/settings.ts` | The settings |
| `tests/` | The handlers against a stand-in for connect that answers as Zendesk does |
| `live/` | The stand-in Zendesk and the proof through a real engine |
