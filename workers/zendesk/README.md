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

iii call zendesk::comments::create ticket_id=7 subject_now='Printer jam' requester_now=ada@example.com public=false body='Looking into it.' status=pending
# { "id": 7, "status": "pending", … }   (a write: it runs once the person approved it)
```

## Configuration

Entry `default-zendesk` in the default Compose namespace (`zendesk` when started directly):

| Setting | Default | What it changes |
| --- | --- | --- |
| `pageSize` | `25` | How many tickets, comments or search results a page holds when the caller does not say (at most 100) |

```json
{ "id": "default-zendesk", "value": { "pageSize": 50 } }
```

Accounts are connected through `connect`. Zendesk lets no app register itself, so an OAuth client is made once per Zendesk account by one of its admins, and given to connect by whoever runs the engine:

1. **In Zendesk** (an admin): Admin Center → Apps and integrations → APIs → OAuth Clients → Add OAuth client. Name it (people see it on the consent page), give it a unique identifier (the client id), kind **Confidential**, and the redirect address `connect::clients::list` shows (`<public_url>/connect/callback`). Copy the secret it shows once. If the account limits a client's scopes, allow `read` and `write`.
2. **On the Connections page** in iii's console, **Set up the app**: the subdomain (`acme`), the client's identifier and its secret, pasted; the console keeps the secret in the secret store with connect as its only reader (`connect::clients::set` is the page's alone).

3. **The person**: opens the Connections page in iii's console, types the subdomain and presses **Connect Zendesk**, then signs in at Zendesk and allows it. An agent hands over the same thing as a link: `connect::accounts::sign-in` with `service=zendesk site=acme`.

The sign-in asks for `read` and `write` and not `impersonate`: the token acts as the person who signed in, with their role. Refresh tokens rotate and lapse after 30 days unused by Zendesk's default; connect checks every account daily, which renews it. A Marketplace global OAuth client works at every subdomain and is given to connect the same way, once per subdomain.

Zendesk answers a token request with `201 Created`, which connect takes like any 2xx.

## Functions

Every function takes `account`, the name of a connected Zendesk account, and uses the default account without it. Reads are `readOnly` and open to agents; the rest act in the person's name and run only once the person approved exactly that call, but for the two deletes ([Permissions](#permissions)).

| Function | Does | Writes |
| --- | --- | --- |
| `zendesk::me::get` | The connected person's own Zendesk user and role |  |
| `zendesk::tickets::list` | The tickets the person can see, by cursor; archived ones only through `zendesk::search` |  |
| `zendesk::tickets::get` | One ticket with every field a person sees, and its `link` |  |
| `zendesk::tickets::create` | Open a ticket, for the person, a requester by email, or a user by id and what they are `called` | yes |
| `zendesk::tickets::update` | Status, priority, type, assignee, group, tags, subject, due date, custom fields; a multi-select that holds something needs `value_now`, all it holds, since the new list takes its place; `updated_at` refuses a stale change; `before` hands back what the ticket was | yes |
| `zendesk::comments::list` | A ticket's conversation, replies and internal notes, with their files |  |
| `zendesk::comments::create` | A reply the requester gets by email, or an internal note, with a status and files | yes |
| `zendesk::attachments::download` | One file from a comment, as base64; `blanked: true` when something in it was changed on the way |  |
| `zendesk::uploads::create` | Upload a file for the next comment; its token holds for 60 minutes, and until it is used anybody signed in to that Zendesk can open the file by its address | yes |
| `zendesk::search` | Zendesk's search syntax across tickets, users, organizations and groups |  |
| `zendesk::views::list` | The person's active views; `complete` is false past 2000 |  |
| `zendesk::views::tickets` | The tickets in one view, in its order |  |
| `zendesk::users::get` | One user: contact details, role, organization, agents' notes |  |
| `zendesk::ticket-fields::list` | The ticket fields and the choices of their drop-downs |  |
| `zendesk::macros::list` | The macros the person can use |  |
| `zendesk::macros::preview` | What a macro would do to a ticket, in words, changing nothing |  |
| `zendesk::macros::apply` | Apply a macro and save the ticket: takes what `::preview` answered, and saves nothing when the macro would do anything else by then | yes |
| `zendesk::api::read` | Any other GET of the Support API v2 |  |
| `zendesk::api::write` | One of the writes [below](#the-writes-zendeskapiwrite-sends) | yes |
| `zendesk::api-tokens::list`, `zendesk::oauth-clients::list`, `zendesk::oauth-tokens::list` | The account's API tokens, OAuth clients and the sign-ins they hold (the person's own, or every user's with `all` for admins), never a token or secret |  |
| `zendesk::api-tokens::update`, `zendesk::oauth-clients::update` | Describe, turn off or on, rename, change where a client sends people back; what the call leaves out is sent again as it was, a client's `kind` and `assignee_id` where Zendesk shows them; since it may not, the line says that it may reset them. It also names each address that goes | yes |
| `zendesk::api-tokens::delete`, `zendesk::oauth-clients::delete`, `zendesk::oauth-tokens::revoke` | Remove one (an API token is turned off first, as Zendesk requires). Removing the client or sign-in connect itself uses ends this account's connection | yes |

The typed functions cover what an agent does every day. The Support API has 693 operations; `zendesk::api::read` reaches every other read with the path from [Zendesk's API reference](https://developer.zendesk.com/api-reference/), under `/api/v2` of the account's own subdomain only, and answer Zendesk's JSON as it is. The path goes to Zendesk as it was given, while connect's span and failures record it as `/api/v2/<raw path>`.

### The writes zendesk::api::write sends

Only these, since a person can agree only to a write whose effect somebody knows. The path is under `/api/v2`, without `.json`; `fields` go in as named here, without Zendesk's wrapper object; `now` says what each id stands for, and nothing changes when Zendesk has it otherwise. Bold fields are needed.

| Write | `fields` | `now` | What follows |
| --- | --- | --- | --- |
| [`POST /tickets/{ticket_id}/merge`](https://developer.zendesk.com/api-reference/ticketing/tickets/tickets/#merge-tickets-into-target-ticket) | **`merged_ticket_id`**, `source_comment`, **`source_comment_is_public`**, `target_comment`, **`target_comment_is_public`**; a public comment needs its text, more than spaces | `ticket`: its subject; `requester`: its requester, by email address, or by name when Zendesk has none; `copied in`: its CCs, by email address with ", " between them, or nobody; `merged ticket`: its subject; `merged requester`: its requester, by email address, or by name when Zendesk has none; `merged copied in`: its CCs, by email address with ", " between them, or nobody; `merged files`, needed when `target_comment_is_public` is true: its files, the oldest first, as `a.png, b.pdf (internal)` with `(internal)` after one on an internal note and `none (a file)` for one called none, or none | The merged ticket closes; its requester and CCs are copied in on the other; no undo. Zendesk does not say what becomes of the incidents of a merged problem |
| [`DELETE /tickets/{ticket_id}`](https://developer.zendesk.com/api-reference/ticketing/tickets/tickets/#delete-ticket) |  | `ticket`: its subject; `requester`: its requester, by email address, or by name when Zendesk has none | It can be brought back for 30 days, then it is gone for good |
| [`PUT /deleted_tickets/{ticket_id}/restore`](https://developer.zendesk.com/api-reference/ticketing/tickets/tickets/#restore-a-previously-deleted-ticket) |  | `ticket`: its subject | Agents see it again; Zendesk does not say here whom it is for |
| [`POST /tickets/{ticket_id}/side_conversations`](https://developer.zendesk.com/api-reference/ticketing/side_conversation/side_conversation/#create-side-conversation) | **`body`**, **`subject`**, **`to`** | `ticket`: its subject; `requester`: its requester, by email address, or by name when Zendesk has none | They are mailed, and added as users if new; triggers may mail others |
| [`POST /tickets/{ticket_id}/side_conversations/{side_conversation_id}/reply`](https://developer.zendesk.com/api-reference/ticketing/side_conversation/side_conversation/#reply-to-side-conversation) | **`body`**, **`to`** | `ticket`: its subject; `requester`: its requester, by email address, or by name when Zendesk has none; `side conversation`: its subject | They are mailed, and added as users if new; triggers may mail others |
| [`PUT /tickets/{ticket_id}/side_conversations/{side_conversation_id}`](https://developer.zendesk.com/api-reference/ticketing/side_conversation/side_conversation/#update-side-conversation) | `state`, `subject` | `ticket`: its subject; `requester`: its requester, by email address, or by name when Zendesk has none; `side conversation`: its subject | Agents see it. Closing or reopening it mails none of its people, who can still reply; triggers may mail others |
| [`POST /organizations`](https://developer.zendesk.com/api-reference/ticketing/organizations/organizations/#create-organization) | `details`, `external_id`, **`name`**, `notes` |  | All agents see it |
| [`PUT /organizations/{organization_id}`](https://developer.zendesk.com/api-reference/ticketing/organizations/organizations/#update-organization) | `details`, `external_id`, `name`, `notes` | `organization`: its name | All agents see it |
| [`PUT /groups/{group_id}`](https://developer.zendesk.com/api-reference/ticketing/groups/groups/#update-group) | `description`, `name` | `group`: its name | All agents see it; with a new name, Explore reports that filter by the old one find nothing |
| [`PUT /macros/{macro_id}`](https://developer.zendesk.com/api-reference/ticketing/business-rules/macros/#update-macro) | `active`, `description`, `title` | `macro`: its title | It changes for every agent who has it; active false takes it from them. Zendesk may reset its actions and whatever else is not given here |
| [`DELETE /macros/{macro_id}`](https://developer.zendesk.com/api-reference/ticketing/business-rules/macros/#delete-macro) |  | `macro`: its title | It is gone for good, for everyone |
| [`PUT /views/{view_id}`](https://developer.zendesk.com/api-reference/ticketing/business-rules/views/#update-view) | `active`, `title` | `view`: its title | It changes for every agent who has it; active false takes it from them |
| [`DELETE /views/{view_id}`](https://developer.zendesk.com/api-reference/ticketing/business-rules/views/#delete-view) |  | `view`: its title | It is gone for good, for everyone |
| [`PUT /suspended_tickets/{suspended_ticket_id}/recover`](https://developer.zendesk.com/api-reference/ticketing/tickets/suspended_tickets/#recover-suspended-ticket) |  | `suspended ticket`: its subject; `sender`: its author.email | It becomes a ticket, or part of the one it was sent for, with this account as requester, NOT the sender; agents may be mailed |
| [`DELETE /suspended_tickets/{suspended_ticket_id}`](https://developer.zendesk.com/api-reference/ticketing/tickets/suspended_tickets/#delete-suspended-ticket) |  | `suspended ticket`: its subject; `sender`: its author.email | It is gone for good, for everyone |

People and their roles, triggers, automations, webhooks, targets, SLAs, settings, marking as spam and deleting tickets permanently are left to a person in Zendesk.

No credential passes through `zendesk::api::read` or `zendesk::api::write`:

- Paths of Zendesk's own credentials (`api_tokens`, `oauth`, `signing_secret`) refuse; the typed credential functions cover them and never return one. Help Center's `integration/token` refuses too, and no function covers it.
- No write in the list takes a password, a token or a secret; a credential reaches Zendesk only by `secret://` reference, which waits on connect.
- Connect blanks credentials in every answer: `secret`, `full_token`, `refresh_token`, `access_token`, `authenticity_token`, `client_secret`, `shared_secret` and `private_key` everywhere; `token` from API and OAuth tokens; `token`, `password` and `api_token` from targets; `raw_request` from target failures; a webhook's `authentication.data`. An upload's `token`, which is not a credential, stays.

A new address an OAuth client may send people back to is https, or http on localhost, and written as a browser has it: a host with other than plain letters in its `xn--` form, which the person reads too, and no user name before the host. One the client has already can stay as it is.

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
- **During early access it blocks destructive actions, bulk exports and changes to admin settings.** Deleting and restoring tickets, merging, API tokens and OAuth clients are here (`zendesk::api::write` for the ones it lists, `zendesk::api-tokens::*`, `zendesk::oauth-*`).
- **Answers shaped and stripped of credentials**, and typed contracts an agent can read before calling.
- **Accounts kept apart through connect**, each at its own subdomain, with the same accounts and labels every other service worker uses.

When the server leaves early access, what it offers that this worker repeats moves to `mcp-client`, and this worker keeps the rest.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Zendesk account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | Zendesk ended the sign-in, or the account lacks a scope | A person signs in again at the link it carries |
| `ServiceUnavailable` | Zendesk or connect could not be reached | Try again later |
| `ServiceRefused` | Zendesk answered with an error: 403 for what the role does not allow, 404, 409 for a ticket changed meanwhile, 422 for a value Zendesk will not take, 429 for its rate limit, or 301 to 308 for a redirect that is not followed: `zendesk::api::read` follows one only to a path of Zendesk's that it reads itself, and no change, nor a read it is held to, follows any | Read its `reason` and `status`, and `redirected_to`, when it is there, for the other host a redirect leads to. A write that was redirected may have happened: look before sending it again |
| `UnexpectedAnswer` | Zendesk answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `NeedsPersonApproval` | The person has not approved exactly this call | Ask through the approval gate; do not retry it unasked |
| `NotWhatWasApproved` | What the call names reads otherwise in Zendesk or was not found (`what`, `reason`); nothing was changed | Read it again, and ask with what it says now |
| `WhoMayUseIt` | A view or a macro was not changed (`reason`): Zendesk does not say who may use it, or refused the change (`status`), and that the group or the person who may use it is gone may be why | Look at the title and the other fields; if they are right, a person sets who may use it in Zendesk first |
| `NotOffered` | The capability's route is not built, or cannot be | Its `route` says which way it goes |

## Permissions

Reads, including `zendesk::api::read` and the credential lists, are open to agents in `iii-permissions.yaml`, and `zendesk::on-config-change` is denied to them. A test holds the file to the contracts' `readOnly` marks.

Any change to a ticket runs the account's triggers, which can mail the requester, the people copied in, the assignee or a group, an internal note's change included. So the worker holds every write to the person's approval of exactly that call (`person-approval`) and refuses with `NeedsPersonApproval` otherwise. The person reads one line, for example:

> Reply in PUBLIC on the Zendesk ticket "Printer jam" (7) of "ada@example.com": "Fixed, closing.", status solved. They are mailed. As account "work"

Who may use a view or a macro is sent again as it is with every change of it, and nothing is changed when Zendesk does not say it. Of a view's left out, [Zendesk's API file](https://developer.zendesk.com/zendesk/oas.yaml) says both that it stays and that all agents then have the view; of a macro's it says nothing for this call. Nor does it say for this call that a macro's title, description and actions stay when they are left out, as the worker leaves out whichever the call does not name: the line says that they may be reset, and the answer's `before` holds them. The answer's `who_may_use_it` says whether it is as before. The line names every field the call changes, with its value, and what the caller wrote stands in quotes in it. It also says what follows from the call as Zendesk documents it; the table above has that in full, and a line without room for all of it says it shorter: that a new requester or recipient is added as a user, that people of a side conversation can still reply, and how long a cut subject is are then left out. Whom a text reaches never is: that the text of a solved problem goes on each incident is in every line, or the call is refused. A long text is cut where that shows, with its length (a subject beside its ticket's number without it) and never inside a link, a host or a mail address: it ends before one. It says when links stand in what is left out, `(71 characters, a link follows)`, not where they lead, and where a line has no room at all otherwise, that goes last. People, groups, files, tags and accounts are never cut, and a call that does not fit in the 256 characters the gate shows is refused, as is a field the function does not take. A `{{placeholder}}` or a `{% tag %}` in a text is refused too, since Zendesk would replace it after the person read it. A `@name` that the cut would hide is named after the text, since a mention copies an agent in. A number says nothing to a person, so a call on a ticket also carries its subject, its requester and, but for `zendesk::api::write`, everyone copied in or following it, and the names of an agent, a group or a field it sets (a merge carries who is copied in on either ticket, since they may then read the other, and with a public comment on the ticket that stays every file of the merged one, internal notes' too, since Zendesk copies them onto that comment; with many people or files, make its comments shorter, or a person merges them in Zendesk; a deleted ticket has only its subject, since Zendesk's list says no more); the worker reads those from Zendesk after the approval and fails with `NotWhatWasApproved`, changing nothing, when Zendesk has it otherwise. What is compared is those names and nothing else: a comment, a status or an assignee somebody changed since the person read the line does not stop the call. Give `updated_at` to `zendesk::tickets::update` for that. A file on a reply is one this worker uploaded, by the name it was uploaded as: Zendesk does not say again what a token stands for, so the worker remembers it for the hour a token lasts, in its own process alone. After a restart, or with a token from elsewhere, the reply is refused and the file is uploaded again.

Solving a problem ticket [solves every ticket linked to it as an incident](https://support.zendesk.com/hc/en-us/articles/4408835103898) and puts the comment on each. So a call that solves one gives how many of them are not solved yet, `incidents_now`; the line says it, and nothing changes when Zendesk has another number by then. It is a number: one incident solved and another linked in between leaves it the same. `zendesk::macros::preview` answers it.

A macro is worked out again after the approval, and nothing is saved when it would do anything else than `zendesk::macros::preview` said, its files by id, name and upload included. A macro that also does something the worker cannot do (`left_out` in the preview) is refused rather than done in part: a person applies it in Zendesk. Zendesk works out the ticket a macro would leave and says nothing there of a side conversation, so each of the macro's actions is held against those the worker does (`src/macro-actions.ts`): any other, and one whose change that ticket does not show (a follower or a CC who is not among them, a tag or a value that is not there), goes into `left_out` by its kind, as do words for one channel only, a second comment, and plain text that says something else than the formatted one. One whose comment may be public or not is refused.

A token `zendesk::api-tokens::update` turns off is [deleted for good after 60 days](https://support.zendesk.com/hc/en-us/articles/10840968198042), which its line says. `zendesk::api-tokens::delete` and `zendesk::oauth-clients::delete` stop everything that signs in with them, at once and for good. Their lines say so, with what Zendesk tells about who uses them: when a token was made, by whom and for whom, and the day it was last used; a client's company and who made it (`zendesk::oauth-tokens::list` with `all` says whose sign-ins it holds). All of that is compared, the last use by its day. `zendesk::me::password::change` and `zendesk::me::two-factor::set-up` would change how the person's own account is signed in to: they are never offered to agents, and refuse.

## Proving it without a Zendesk

`live/fake-zendesk.ts` is a stand-in Zendesk with two accounts on two loopback ports, each its own subdomain with its own tickets, agent and sign-ins: OAuth with PKCE and a client secret, rotating refresh tokens, and the Support API calls this worker makes, shaped as Zendesk documents them. It proves the wiring (sites, sign-in, renewal, every function through engine and connect), not that Zendesk takes each request as written: that waits for a real account.

`live/prove.ts` registers the service with connect at `http://localhost:{site}` (the one plain-HTTP address connect takes, the port being the site) and gives connect the stand-in's client for each site in turn. It signs the first account in by calling connect's pages as the http worker would, reads everything as it and checks that writes refuse without the person's approval, then signs in the second and checks it sees only its own Zendesk. Afterwards it removes the accounts, the client and the secret, and registers the worker's real description again. It refuses to run on an engine that already has a Zendesk client or account, because it replaces both while it runs. The worker's settings entry stays. Only a service id's owner may register it, so run it on a scratch engine whose connect has `CONNECT_SERVICE_OWNERS={"zendesk":"zendesk-proof"}` in its environment, and restart the zendesk worker once that is gone.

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
| `src/ticket-change-contracts.ts`, `src/ticket-changes.ts` | Opening, changing and answering tickets, applying macros, uploading: what asks the person |
| `src/asking.ts`, `src/words.ts`, `src/describing.ts` | A contract that asks, its line, and the lines served |
| `src/held.ts` | What an id in an approved call has to name, read from Zendesk before anything changes |
| `src/api-table.ts`, `src/api-writes.ts` | The writes `zendesk::api::write` sends, and how a call is held to them |
| `src/macro-actions.ts` | The actions of a macro this worker does, and what is left out |
| `src/changed.ts` | How a change is worded, and the one pattern `zendesk::macros::apply` holds a macro's changes to |
| `src/who-may-use.ts` | Who may use a view or a macro, before and after a change |
| `src/not-offered.ts` | `NotOffered`, and the shape of a function whose route is not built |
| `src/raw.ts` | Zendesk's answers as read, and how they become the shapes |
| `src/paging.ts` | Zendesk's two kinds of paging: by cursor for tickets and comments, by page number for configuration |
| `src/tickets.ts`, `src/conversation.ts`, `src/workspace.ts`, `src/macros.ts`, `src/api.ts`, `src/credentials.ts` | The handlers |
| `src/planned.ts` | The refusals, each with its route |
| `src/settings.ts` | The settings |
| `tests/` | The handlers against a stand-in for connect that answers as Zendesk does |
| `live/` | The stand-in Zendesk and the proof through a real engine |
