# jira-service-management

Jira Service Management as functions on the engine, for any Atlassian account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect): what a customer does in the portal (raise a request, follow it, reply, share it, approve, cancel, rate) and what an agent does in the agent view (queues, SLAs, internal notes, customers and organisations, the knowledge base, Assets, on-call and alerts), with every operation of Atlassian's three Service Management documents (the REST API, Assets, and the Operations API) as a typed function beside them.

## Install

```sh
iii call compose::add worker=connect worker=jira-service-management
```

It needs [connect](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect) on the same engine, which holds the Atlassian accounts and adds their credentials to each request.

## Quickstart

```sh
iii call jira-service-management::requests::list --json '{"ownership":"OWNED_REQUESTS","status":"OPEN_REQUESTS"}'
# { "requests": [ { "key": "HELP-12", "status": "Waiting for support", "fields": [ … ], … } ], "next_start": null }

# Asks the person first: PUBLIC, THE CUSTOMER READS THIS. Comment on HELP-12 "Screen broken": saying "Thanks, that fixed it."
iii call jira-service-management::comments::create --json '{"key":"HELP-12","public":true,"text":"Thanks, that fixed it.","names":{"request":"Screen broken"}}'
# { "id": "10520", "public": true, "text": "Thanks, that fixed it.", … }
```

## Configuration

Entry `default-jira-service-management` in the default Compose namespace (`jira-service-management` when started directly); a change applies to the next call, without a restart. An account is connected through connect (see Connect an account, below).

| Setting | Default | What it changes |
| --- | --- | --- |
| `default_site` | empty | The site a call uses when it names none and the account reaches several, or always for an API token account (by name or address, not cloud id) |
| `page_size` | `25` | How many a hand-written list answers when the call does not say (1 to 100) |

`pnpm call configuration::set '{"id":"default-jira-service-management","value":{"default_site":"example","page_size":25}}'`

## How it works

Service Management is a service of the Atlassian suite, beside [Jira](https://github.com/JustYannicc/iii-workers/tree/main/workers/jira) and [Confluence](https://github.com/JustYannicc/iii-workers/tree/main/workers/confluence). One Atlassian sign-in serves all three, each turned on by itself. It runs on the Jira site, so its sites are Jira's. Its three APIs all live under `https://api.atlassian.com`: the REST API at `/ex/jira/<cloud id>/rest/servicedeskapi/…`, Assets at `/ex/jira/<cloud id>/jsm/assets/workspace/<workspace id>/v1/…`, and the Operations API at `/jsm/ops/api/<cloud id>/v1/…`. The worker holds no token; every request goes through `connect::request`.

The worker's name is the product's, `jira-service-management`, rather than the acronym: every function id starts with the worker's name, so `jira-service-management::requests::list` is the shortest clear form.

## Sites

Every function takes `site`, the Jira site's name, address or cloud id, and without it uses the `default_site` setting when the account reaches that site, else the account's only site, else fails with `SiteNotFound` listing the sites. `jira-service-management::sites::list` answers them.

## Connect an account

The Atlassian OAuth app is the suite's, set up once as [Jira's README](https://github.com/JustYannicc/iii-workers/blob/main/workers/jira/README.md#connect-an-account) describes. For Service Management, add to that app the **Jira Service Management API** with the classic scopes `read:servicedesk-request`, `write:servicedesk-request` and `manage:servicedesk-customer` and the granular `read:knowledgebase:jira-service-management`, `read:requesttype:jira-service-management`, `write:requesttype:jira-service-management`, `read:request.attachment:jira-service-management` and `read:request.comment:jira-service-management`; the **Jira API** scopes `read:jira-work`, `manage:jira-project` and `read:user:jira`; the **Assets API** scopes `read:cmdb-object:jira`, `write:cmdb-object:jira`, `delete:cmdb-object:jira`, `read:cmdb-schema:jira`, `read:cmdb-type:jira`, `read:cmdb-attribute:jira` and `read:cmdb-config:jira`; and the Operations scopes `read:ops-config:jira-service-management`, `write:ops-config:jira-service-management`, `read:ops-alert:jira-service-management` and `write:ops-alert:jira-service-management`. With the suite's `read:me` and `offline_access` that is 24, which every account needs. Then tick the later ones [below](#later-rights). Open **Connections** in iii's console. For a new account, choose **Connect Atlassian** and sign in. The list that opens has the services to ask for ticked. If Jira Service Management is off for an account, choose **Choose services** in the account's menu, tick it and approve access at Atlassian.

### Later rights

Asked for since a later version, in `MORE_SCOPES` of `src/service.ts`. **Whoever runs the engine ticks them in the Atlassian app first,** at [developer.atlassian.com](https://developer.atlassian.com/console/myapps/) under **Permissions**, before this version runs: [by Atlassian's guide](https://developer.atlassian.com/cloud/oauth/getting-started/implementing-oauth-3lo/) a sign-in may only ask for scopes its app has, so without them nobody could connect Service Management or sign in again. An Atlassian account has one sign-in for the suite: while Service Management is on for it, or is ticked for a new one, signing in for Jira or Confluence fails too. An account that is connected already stays as it was. Nothing is reviewed at Atlassian for one's own app.

| Under | Scopes | For |
| --- | --- | --- |
| Jira API | `read:jira-user` | What a person is called, by their account id |
| Assets API | `write:` and `delete:` of `cmdb-schema:jira`, `cmdb-type:jira`, `cmdb-attribute:jira` and `cmdb-config:jira`; `read:cmdb-icon:jira`; `import:import-configuration:cmdb` | What an Assets administrator does |
| Jira Service Management API, Operations | `delete:ops-config:jira-service-management`, `delete:ops-alert:jira-service-management` | Deleting on-call configuration and alerts |
| Jira Service Management API, stakeholder communications | `read:`, `write:` and `delete:` of `stakeholder-comms.page`, `stakeholder-comms.stakeholder` and `stakeholder-comms.subscriber`; `read:` and `write:` of `stakeholder-comms.component` and `stakeholder-comms.incident`; `read:stakeholder-comms.assignment`; each with `:jira-service-management` at its end | Status pages and who is told |

- **An account connected before goes on working as it is.** It lacks these until its person signs in again: **Connections**, the account's menu, **Sign in again**. A function that needs one fails with `SignInRequired`, which carries the link, before anything is sent.
- An Atlassian account has one sign-in for Jira, Confluence and Service Management. Atlassian recommends fewer than 50 scopes for an app and names no limit; the token carries them all, and [a developer once met a limit on its size](https://community.developer.atlassian.com/t/jira-oauth-2-and-max-header-size/56658). Try it with one account before the others.
- Atlassian's own documents of the Operations API and of Assets name these scopes; its page of scopes does not list all of them. If the console does not offer one, take it out of `MORE_SCOPES`.

### What a person consents to

Reading and raising requests, commenting, approving and moving them along in their name; managing the customers and organisations of desks they administer; reading queues, SLAs and the knowledge base; reading, creating, changing and deleting Assets objects and reading what describes them; reading and changing on-call schedules and their configuration, and raising, acknowledging, closing and noting alerts; and, for a project administrator, creating and deleting request types. Atlassian grants each only as far as the person's own permissions reach: `manage:jira-project` does nothing for someone who does not administer the project.

```sh
pnpm call connect::accounts::sign-in '{"service":"jira-service-management","account":"work"}'   # the link to open
```

An account that is a scoped API token serves the same functions once connect links such tokens; see Jira's README, "An API token instead of a sign-in".

## Functions

Every function takes `account`, the name of a connected Atlassian account (the default without it), and `site` (above). Functions that change nothing are marked `readOnly`.

### What asks, what runs, what refuses

`src/marks.ts` says for each of the 203 generated writes what it does in the person's name, and why; the 14 written by hand say it in their contracts. What the marks mean is in [person-approval](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval).

|  | Generated | By hand | Which |
| --- | --- | --- | --- |
| Runs | 3 |  | The account's own mails about a request, and a file that is on no request yet |
| Asks | 101 | 7 | Requests, comments, approvals, customers and organisations, alerts, on-call set-up, how the account itself is told, integrations and syncs, Assets objects, their schemas, types and statuses |
| Refuses | 99 | 7 | See below |

Nearly everything here is mailed to a customer or decides whom an alarm calls, so nearly every write asks. The line says it first, in capitals: who reads a comment, whom an alert CALLS, what it SILENCES, where NOBODY is called, what is SWITCHED OFF, and what holds FOR EVERY TEAM or for the WHOLE SITE.

**A call that asks carries names.** An id tells the person nothing, so the call says what each thing it names is called now, under `names`. Read them first; each function's contract lists the ones it wants and where to read them:

```sh
pnpm call jira-service-management::ops::ack-alert '{"id":"…","names":{"alert":"#1791 Disk full"}}'
```

Once the person approved, the worker reads each name from Atlassian again. If one is called otherwise by then, or Atlassian does not say, the call fails with `NotWhatWasApproved` and nothing is changed.

- Names of people need the right `read:jira-user`, one of the [later ones](#later-rights). An account without it is told to sign in again before Atlassian is asked.
- A new customer (`customers::create`) and people let into a desk (`customers::add`) may be mailed about it, and the line says so: Atlassian's reference does not say whether they are. When one of several account ids is wrong, `customers::add` fails, and Atlassian may have let the others in all the same. `api::invite-customer` always mails. A new customer has an account on the site, which opens every desk [set to be open](https://support.atlassian.com/jira-service-management-cloud/docs/change-project-customer-permissions/) to anyone with one.
- `public` has to be said by every comment and file: `true` and the customer reads it, `false` for an internal note. Atlassian does not say who reads the comment of a transition, so its line says that the customer may.
- A field a function does not take is refused by its name, never dropped. `fields` of a new request takes neither `summary` nor `description`, which have inputs of their own, nor `attachment`, whose temporary ids tell the person nothing: raise the request, then `attachments::add`. A choice goes as `{ "id": "2" }` or `{ "value": "Left" }`, with a `child` below it where the field has one, and a person as `{ "accountId": "…" }`. A plain text or number goes only where Atlassian says that the field holds a text, a number, a date or labels: elsewhere it could be an id nobody reads, and is refused.
- What two can share the name of has its id beside it, the end of a long one: `"Nights" (id …1e9b42)`. So it is for schedules, rotations, teams, policies, rules, escalations, integrations, syncs, maintenances, roles, organisations, request types, custom fields and what Assets is made of, and for whoever is given something or loses it. In a full line of people who are called, their names stand alone, unless two of them share one, and it says `(no ids)`. A heartbeat is known by its name alone, an alert by its number and an object by its key.
- Where a call is silent, Atlassian fills in. These have to be given: `enabled` of a new heartbeat and of a changed integration, sync or escalation, `timezone` of a schedule, of a new routing rule with hours and of every changed one, `length` of a changed rotation, `alertPriority` of a changed heartbeat. These are in the line: the priority of an alert and of a heartbeat's alarm, where an alert comes from, how long a turn is, how an escalation starts over, and that a new notification rule without criteria is `for EVERY alert`. Two are not said: a new schedule or escalation is on (the line says SWITCHED OFF otherwise), and a heartbeat's alarm without `alertMessage` says that it is expired.
- A maintenance says of each thing whether it is ON or OFF, and what follows: an integration or a sync that is off brings no alarms, while a policy that is on can hold them back. So once one ends, alarms may come, or a policy may silence them. Atlassian does not say whether each thing goes back to how it was when a maintenance ends early, is deleted or gets other rules, so the line says only what may follow. `names.now` holds the state, the kind, the name and the id of each: `OFF policy Quiet hours (id …af8fca)`. New `rules` take the place of all it held: the line says `instead of` and what follows for each that is dropped, and an empty list is refused. Atlassian lets one that runs be ended, not deleted. A policy of the whole site changes alarms, or silences them; only a team's can delay them.
- A list a change gives takes the place of the one there is. What the new one leaves out stands in the line, `no longer CALLING "schedule Nights (id …1e9b42)"`, and in `names.dropped`: whom an escalation or a routing rule called, the rotations of an override, the tags of a heartbeat, the steps, schedules and times of a notification rule, and the values of an Assets attribute that held several or is emptied. A call that gives such a list needs `names.dropped`, an empty list when nothing goes: without it the call is refused, and nothing changes, and one that leaves something out unsaid is stopped after the approval. A team that is still called, but not all of it, stands there as `ALL of team Roofers (id …8e1b07)`, and what Atlassian has no name for as `schedule (name unknown) (id …1e9b42)`. In a full line an id there goes, unless two share the name. A changed override names its `rotationIds`, or `null` for every rotation. Of conditions, hours and what an integration passes on the line says that others take their place, and where it has room that alerts which do not fit may reach nobody: the answer has the old ones as `before`. A condition somebody wrote as a query goes when a routing rule or a notification rule gets basic `criteria` (any type but `advanced-query`): the line says `REPLACES its advanced condition`, and `names.dropped` has to hold `its advanced condition`. A query in place of a query takes nothing away, and `names.dropped` is `[]`; `criteria` left out stay. A rule that told of schedules has none, so a change to one of alerts without `criteria` needs `names.tellsOf`, what the rule tells of now, and its line says `maybe for EVERY alert now`.
- A line holds 256 characters. People, addresses and dates stand whole; names with an id, titles and texts may be cut, visibly, never inside an address: where one would be cut, the text ends before it. Behind a text the line says how many links follow in what is not shown: `(166 characters, a link follows)`. What does not fit is refused. A working week reads `Mon–Fri 08:00–18:00`, and what the steps of an escalation share is said once, so six people with short names and a working week fit, and so do five short steps. For longer names, or with `account` and `site` given, make a rotation with its people first and set its hours with `ops::update-rotation`; a longer escalation is made in Jira.
- approval-gate's card shows a text of a call up to 256 characters. A call with a longer one needs the gate's receipt key ([signed receipts](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval#signed-receipts)): without it, it fails as `NeedsPersonApproval` even after the person said yes.
- **An address with letters of another alphabet, or a host that reads otherwise than it is written, says so in words** ([addresses](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval#addresses)): a new customer's, and where an alarm reaches this account. An address inside a text is not looked at.
- `<function>::describe` answers the line a call would show, without calling anything.
- Six changes keep what the call leaves out, since Atlassian does not say that it stays: an escalation, a rotation, an Assets object with its other attributes, an object type, a schema and a status. What is there is read once the person approved and sent back as it is. Nothing is changed when an answer lacks what Atlassian always says of such a thing (an escalation's steps, a rotation's people, start and kind of turns, a type's icon), when an attribute holds a value no call can set again (the failure names it; change that object in Assets itself), or when a date of a rotation is off the half hour, since Atlassian would move it: give that date. Of an escalation's `repeat` given in part, Atlassian's defaults fill the rest. Whether an object's own picture stays is not documented. A name shown beside the thing's own stays; where both are the same, a new name is sent as the shown one too.
- A change that puts a new value in place of an old one answers `{ answer, before }`, with the fields it changed as they were; `requests::transition` puts `before` beside its key. A change whose old value cannot be read is not made. What is added, deleted, or given another place among actions has none. An action is put beside another; Atlassian does not say on which side, and the line says so.
- An escalation is looked for in the call's team, or in the teams an alert already goes to, then among the site's own. One of another team cannot be named, and the call is refused.
- An Assets attribute is shown by its name and what its value reads as: another object's label, a person's name, a status. One that holds a project is refused: Assets does not say what the id is called.

**What always refuses**, unsent, with `NotOffered` naming another way:

| Refuses | How many | Instead |
| --- | --- | --- |
| What no line can say the effect of: making roles, policies of the whole site, ways onto a server and their keys; Assets attributes, running an import, deleting a schema, a type or a status | 28, and `portal-password::set` | A Jira admin, in Jira. No agent ever calls these: `iii-permissions.yaml` and agent-guard's default list deny them |
| Deleting what alarms go through, and changing status pages | 55 | The person, in Jira, until their lines are written |
| Hidden properties, a comment with files by temporary ids, a team's policies, settings that can hold a key, an alert's services | 16 | `attachments::add` for the files, `comments::create` for the text; else the person, in Jira |
| What Service Management's API lacks | 6 by hand | [Below](#not-offered-yet-functions-that-name-their-route) |

Not proven on a real site: that Atlassian mails and calls after a change by its API as it does after a click in Jira. The lines assume that it does.

### Hand-written

They read and write plain text, and answer the fields a person reads rather than Atlassian's whole JSON.

| Function | Does | Writes |
| --- | --- | --- |
| `jira-service-management::sites::list` | The sites the account reaches |  |
| `jira-service-management::service-desks::list` | Service desks the account can raise requests in |  |
| `jira-service-management::request-types::list` | A service desk's request types |  |
| `jira-service-management::request-types::fields` | What a request type asks for: required fields, allowed values |  |
| `jira-service-management::requests::list` | Customer requests by ownership, status, approval, desk or words in the summary |  |
| `jira-service-management::requests::get` | One request, its status and what was asked |  |
| `jira-service-management::requests::create` | Raise a request, optionally on behalf of a customer (by account id) | asks |
| `jira-service-management::comments::list` | A request's comments, public and internal |  |
| `jira-service-management::comments::create` | A public reply with `public: true`, or an internal note with `false` | asks |
| `jira-service-management::transitions::list` | The transitions a request can take now |  |
| `jira-service-management::requests::transition` | Move a request, optionally with a comment the customer may read | asks |
| `jira-service-management::customers::create` | Make a customer account on the site for an email address; needs a Jira administrator | asks |
| `jira-service-management::customers::add` | Let people who have an account into a desk as its customers, by account id; needs the desk's administrator | asks |
| `jira-service-management::approvals::list` | A request's approvals, and whether the account may answer |  |
| `jira-service-management::approvals::answer` | Approve or decline | asks |
| `jira-service-management::attachments::add` | Attach files (base64) to a request by its key, public or internal, with a comment | asks |
| `jira-service-management::attachments::download` | An attachment of a request, or its thumbnail, as base64 with its type |  |
| `jira-service-management::assets::search` | Assets objects matching an AQL query, in the site's workspace |  |

### Generated: Atlassian's three Service Management documents

Every operation of three Atlassian documents is a function, 385 in all: the 73 of the [Service Management REST API](https://developer.atlassian.com/cloud/jira/service-desk/rest/) as `jira-service-management::api::<operation>`, the 64 of [Assets](https://developer.atlassian.com/cloud/assets/rest/) as `jira-service-management::assets::<operation>`, and the 248 of the [Operations API](https://developer.atlassian.com/cloud/jira/service-desk-ops/rest/v1/intro/) (on-call schedules, rotations, alerts, incidents, integrations, teams, status pages) as `jira-service-management::ops::<operation>`. The name is the operation's in kebab case: `getQueues` is `jira-service-management::api::get-queues`, `addRequestParticipants` is `jira-service-management::api::add-request-participants`. They are generated from Atlassian's own OpenAPI document by [`packages/atlassian`](https://github.com/JustYannicc/iii-workers/tree/main/packages/atlassian): the input is the operation's documented path and query parameters with Atlassian's names (`serviceDeskId`, `issueIdOrKey`), a JSON body as `body`, an upload as `files: [{ base64, content_type, name }]`, plus `account` and `site`; the answer is Atlassian's JSON, typed as its documentation describes it and read leniently, and one in another form is passed on as it came, so a change that went out never reads as failed for its answer. GETs, but for a heartbeat's ping, and the POSTs that only check or search are `readOnly`; the rest are writes, which take the fields their contracts list. Callers import each contract from `jira-service-management/contracts` under its segment and name (`apiGetQueues`, `assetsObjectFind`, `opsGetOnCalls`).

Every Assets operation takes `workspaceId`, the site's Assets workspace, which `jira-service-management::api::get-assets-workspaces` answers (`jira-service-management::assets::search` finds it itself). The Operations API lives under `api.atlassian.com/jsm/ops/api/<cloud id>/v1`; the cloud id is the chosen site's, filled in, never passed. Answers that are files (an on-call calendar, an attachment) come back as base64 through connect's download.

Find one with `engine::functions::list` and the prefix:

```sh
pnpm call engine::functions::list '{}' | grep -E 'jira-service-management::(api|assets|ops)::'
pnpm call jira-service-management::api::get-queues '{"serviceDeskId":"1"}'
pnpm call jira-service-management::api::get-sla-information '{"issueIdOrKey":"HELP-12"}'
pnpm call jira-service-management::ops::get-on-calls '{"scheduleId":"…"}'
```

96 of them are experimental at Atlassian: 15 of the REST API (a desk's customers, feedback, creating and deleting request types and their properties, a comment's attachments, all request types) and 81 of the Operations API. The worker sends `X-ExperimentalApi: opt-in` with every request, so they answer. It also sends `X-Atlassian-Token: no-check`, which uploads need. Neither is a credential.

The answer of a function that downloads a file says `blanked: true` when something in the file was changed on the way, so it is not byte for byte what Atlassian sent.

Attaching a file is one call, `jira-service-management::attachments::add` with the request's key, which does Atlassian's two: an upload to the desk, then attaching it. `jira-service-management::api::attach-temporary-file` does the first alone; `jira-service-management::api::create-comment-with-attachment`, the second, refuses, since temporary ids tell the person asked nothing. `jira-service-management::attachments::download` reads one back through connect's download, which follows Atlassian's redirect to the file without the credential.

An operation that its account was not granted the scope for, or that Atlassian offers only to an app's own credential or to basic authentication, fails before anything is sent: Atlassian would answer 401, and two of those make connect mark the sign-in broken. The first fails with `SignInRequired`, the second with `NotOffered`, naming why and what would let it. 54 reads need a [later right](#later-rights): 12 of Assets and 42 of the Operations API, most of them status pages and who follows them. 3 Assets operations take no sign-in at all and always fail so. A test keeps what a person does every day out of both.

What an answer hands out that works without the sign-in never reaches a function or an agent. The service withholds it (`WITHHELD` in `src/service.ts`), and connect answers `[withheld]` in its place: a JEC channel's `apiKey`; an Assets object avatar's `mediaJwtToken`; an integration's or a sync's `typeSpecificProperties` (a webhook's URL and headers, an API key); and a status page's `webhookEndpoint`, in every answer; an alert attachment's temporary download `url` and a status page's `webhook` only on those endpoints, being common names. The functions still answer the rest: a withheld field takes any JSON in their answers. No function takes such a field in a call: a credential is not taken in clear, and connect cannot yet put one named by `secret://` reference into a body. `ops::update-2` refuses `typeSpecificProperties` by its name, and what needs it always refuses; the person sets it in Jira. `jira-service-management::ops::get-jec-channel` says in its contract that its answer is a credential (`returnsCredential`), and no agent calls it. `jira-service-management::ops::create-jec-channel` fails with `NotOffered`, unsent: a channel made here would have a key nobody could read. So does `jira-service-management::assets::generate-bearer-token`, which answers an Assets import source's bearer token, whatever scopes are added. Both wait until connect can keep such a credential in iii's secret store and answer its `secret://` reference.

### Not offered yet: functions that name their route

What a person can do in the web app and the API does not offer is a function all the same, under the name it keeps once a route is built. Today each fails with `NotOffered` (`capability`, `reason`, `route`), so a caller sees the gap and what will close it.

| Function | Planned route |
| --- | --- |
| `jira-service-management::canned-responses::list` | Atlassian's GraphQL API (`jiraCannedResponse`) once its OAuth scope is known, else the browser worker |
| `jira-service-management::canned-responses::create` | The browser worker: comment box > Canned responses |
| `jira-service-management::reports::get` | The browser worker: Reports |
| `jira-service-management::sla-goals::list`, `jira-service-management::sla-goals::update` | The browser worker: Project settings > SLAs |
| `jira-service-management::portal-settings::update` | The browser worker: Project settings > Portal settings |
| `jira-service-management::request-types::update` | The browser worker: Project settings > Request types |
| `jira-service-management::queues::create` | The browser worker: Queues > Manage queues |
| `jira-service-management::automation-rules::list`, `jira-service-management::automation-rules::set-state` | Atlassian's Automation REST API, which takes API tokens only: an API token account in the Atlassian suite, which connect does not hold yet |

### Not possible: a function that says why

What no route can do for an agent still has its function, which fails with `NotPossible` (`capability`, `reason`), saying why and what to do instead, without sending anything.

| Function | Why, and what instead |
| --- | --- |
| `jira-service-management::portal-password::set` | Only the customer sets their portal password, by a link Atlassian sends to their own mailbox; `jira-service-management::api::invite-customer` mails them that link |

A browser route is iii's stock `browser` worker on Atlassian's own page, with the account signed in to Atlassian in the browser worker's profile once by a person; nothing here signs in.

## The web app, feature by feature

What a person does in the customer portal and the agent view, feature by feature, and how this worker does it: **through the API** (the functions named), **through another route** (the route named, with a function where a person would ask for it), or **not possible** (why). A request is also a Jira issue: what the agent view does to its Jira fields is the `jira` worker's, named by its generated functions.

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| Choose a site, see which sites the account reaches | `jira-service-management::sites::list` |  |  |
| Help center: the service desks and portals | `jira-service-management::service-desks::list`, `jira-service-management::api::get-service-desks`, `jira-service-management::api::get-service-desk-by-id`, `jira-service-management::api::get-info` |  |  |
| Portal: browse request types and their groups | `jira-service-management::request-types::list`, `jira-service-management::api::get-request-types`, `jira-service-management::api::get-request-type-groups`, `jira-service-management::api::get-all-request-types`, `jira-service-management::api::get-request-type-by-id` |  |  |
| Portal: see what a request form asks | `jira-service-management::request-types::fields`, `jira-service-management::api::get-request-type-fields` |  |  |
| Portal: raise a request, for oneself or on behalf of a customer | `jira-service-management::requests::create`, `jira-service-management::api::create-customer-request`, `jira-service-management::api::validate-customer-request` |  |  |
| Portal: my requests, by status, organisation or approval | `jira-service-management::requests::list`, `jira-service-management::api::get-customer-requests` |  |  |
| Portal: view a request and its status history | `jira-service-management::requests::get`, `jira-service-management::api::get-customer-request-by-id-or-key`, `jira-service-management::api::get-customer-request-status` |  |  |
| Portal: read the conversation | `jira-service-management::comments::list`, `jira-service-management::api::get-request-comments`, `jira-service-management::api::get-request-comment-by-id` |  |  |
| Portal: reply | `jira-service-management::comments::create`, `jira-service-management::api::create-request-comment` |  |  |
| Portal: attach a file to a request or reply | `jira-service-management::attachments::add` |  |  |
| Portal: see a request's and a comment's attachments | `jira-service-management::api::get-attachments-for-request`, `jira-service-management::api::get-comment-attachments` |  |  |
| Portal: download an attachment or its thumbnail | `jira-service-management::attachments::download`, `jira-service-management::api::get-attachment-content`, `jira-service-management::api::get-attachment-thumbnail` (all three answer the file's bytes as base64 through connect's download) |  |  |
| Portal: share a request with participants, or stop sharing | `jira-service-management::api::get-request-participants`, `jira-service-management::api::add-request-participants`, `jira-service-management::api::remove-request-participants` |  |  |
| Portal: approve or decline | `jira-service-management::approvals::list`, `jira-service-management::approvals::answer`, `jira-service-management::api::get-approvals`, `jira-service-management::api::get-approval-by-id`, `jira-service-management::api::answer-approval` |  |  |
| Portal: cancel or resolve a request (the customer's transitions) | `jira-service-management::transitions::list`, `jira-service-management::requests::transition`, `jira-service-management::api::get-customer-transitions`, `jira-service-management::api::perform-customer-transition` |  |  |
| Portal: rate the service and leave feedback | `jira-service-management::api::get-feedback`, `jira-service-management::api::post-feedback`, `jira-service-management::api::delete-feedback` |  |  |
| Portal: turn a request's notifications on or off | `jira-service-management::api::get-subscription-status`, `jira-service-management::api::subscribe`, `jira-service-management::api::unsubscribe` |  |  |
| Portal and agent view: search and read knowledge base articles | `jira-service-management::api::get-articles`, `jira-service-management::api::servicedesk-get-articles`, `jira-service-management::api::view-article` |  |  |
| Portal: profile (language, time zone, email notifications) |  | The browser worker on the portal's profile page; the language also through Jira's `setLocale` with an API token account |  |
| Agent: queues, their counts and the requests in each | `jira-service-management::api::get-queues`, `jira-service-management::api::get-queue`, `jira-service-management::api::get-issues-in-queue` |  |  |
| Agent: make, change or reorder a queue |  | `jira-service-management::queues::create`: the browser worker, Queues > Manage queues |  |
| Agent: a request's SLAs, time left and breaches | `jira-service-management::api::get-sla-information`, `jira-service-management::api::get-sla-information-by-id` |  |  |
| Agent: assign a request | `jira::api::assign-issue` on the request's key |  |  |
| Agent: internal note versus reply to the customer | `jira-service-management::comments::create` with `public`, `jira-service-management::comments::list` with `public_only`, `jira-service-management::api::create-request-comment` |  |  |
| Agent: transition by the workflow | `jira::api::get-transitions`, `jira::api::do-transition`; the customer's own: `jira-service-management::requests::transition` |  |  |
| Agent: edit fields, priority, the request type, watchers, work logged | `jira::api::edit-issue`, `jira::api::add-watcher` and Jira's other issue functions on the request's key |  |  |
| Agent: link a request to Jira issues, or raise a linked one | `jira::api::link-issues`, `jira::api::create-issue` |  |  |
| Agent: a desk's customers: list, invite, remove, revoke portal-only access | `jira-service-management::api::get-customers`, `jira-service-management::api::invite-customer`, `jira-service-management::api::remove-customers`, `jira-service-management::api::revoke-portal-only-access-for-user` |  |  |
| Agent: create a customer, or add existing customers to a desk | `jira-service-management::customers::create`, `jira-service-management::customers::add`, `jira-service-management::api::create-customer`, `jira-service-management::api::add-customers` |  |  |
| Agent: organisations: list, create, delete, their members and desks; hidden properties always refuse | `jira-service-management::api::get-organizations`, `jira-service-management::api::get-organization`, `jira-service-management::api::create-organization`, `jira-service-management::api::delete-organization`, `jira-service-management::api::get-users-in-organization`, `jira-service-management::api::add-users-to-organization`, `jira-service-management::api::remove-users-from-organization`, `jira-service-management::api::get-properties-keys`, `jira-service-management::api::get-property`, `jira-service-management::api::organization-get-organizations`, `jira-service-management::api::add-organization`, `jira-service-management::api::remove-organization` |  |  |
| Agent: write or edit a knowledge base article | `confluence::api::create-page` and Confluence's page functions in the linked space: articles are Confluence pages |  |  |
| Agent: insert or save a canned response |  | `jira-service-management::canned-responses::list`, `jira-service-management::canned-responses::create`: Atlassian's GraphQL API, else the browser worker |  |
| Agent: reports (workload, satisfaction, created versus resolved, SLA, custom) |  | `jira-service-management::reports::get`: the browser worker, Reports |  |
| Agent: find Assets objects | `jira-service-management::assets::search`, `jira-service-management::api::get-assets-workspaces`, `jira-service-management::api::get-insight-workspaces` |  |  |
| Agent: view, create, change or delete Assets objects, their attributes, history and the requests they are connected to; read schemas and object types | `jira-service-management::assets::object-find`, `jira-service-management::assets::object-create`, `jira-service-management::assets::object-update`, `jira-service-management::assets::object-delete`, `jira-service-management::assets::object-find-attributes`, `jira-service-management::assets::object-find-history-entries`, `jira-service-management::assets::object-connected-tickets`, `jira-service-management::assets::objects-by-aql`, `jira-service-management::assets::schema-list` and the other Assets reads |  |  |
| Admin: Assets schemas, object types, statuses, kinds of reference; stop an import or its schedule | `jira-service-management::assets::schema-create`, `jira-service-management::assets::schema-update`, `jira-service-management::assets::object-type-create`, `jira-service-management::assets::object-type-update`, `jira-service-management::assets::object-type-change-position`, `jira-service-management::assets::status-create`, `jira-service-management::assets::status-update`, `jira-service-management::assets::reference-type-create`, `jira-service-management::assets::cancel-import`, `jira-service-management::assets::delete-import-schedule`, all with the [later rights](#later-rights) |  |  |
| Admin: Assets attributes, inheritance, running an import, deleting a schema, a type or a status |  | Served under `jira-service-management::assets::<operation>`, always refused with `NotOffered`: an Assets admin does these in Jira |  |
| Agent: who is on call, schedules, rotations and overrides; alerts: list, acknowledge, assign, escalate, snooze, note, close | `jira-service-management::ops::list-schedules`, `jira-service-management::ops::get-on-calls`, `jira-service-management::ops::get-next-on-calls`, `jira-service-management::ops::list-alerts`, `jira-service-management::ops::create-alert`, `jira-service-management::ops::ack-alert`, `jira-service-management::ops::assign-alert`, `jira-service-management::ops::escalate-alert`, `jira-service-management::ops::snooze-alert`, `jira-service-management::ops::add-alert-note`, `jira-service-management::ops::close-alert` and the other Operations functions |  |  |
| Agent: open an alert's attachment |  | connect downloading the temporary URL an answer names, without passing it on (Needs from Connect); `jira-service-management::ops::get-attachment` answers the URL as `[withheld]` |  |
| Admin: on-call configuration: teams, escalations, routing and notification rules, integrations (renamed, turned on or off), heartbeats, maintenance | The Operations functions of those areas under `jira-service-management::ops::<operation>`; what holds for every team too: its maintenances and escalations, and its policies switched, moved or deleted. Deleting what is one team's always refuses for now; a policy, an integration, an action or a role is made in Jira |  |  |
| Admin: see or set an integration's or an action's type-specific properties (a webhook's URL and headers, email and API settings) |  | The browser worker: Operations > Integrations; through the API once connect puts a secret named by `secret://` reference into a request body. `jira-service-management::ops::get-2` answers them as `[withheld]`, and no function takes them: they may hold a credential |  |
| Agent: status pages and stakeholder updates |  | Served under `jira-service-management::ops::<operation>`, the reads with the [later rights](#later-rights); changing them always refuses with `NotOffered` for now |  |
| Admin: create or delete a request type, read its properties, who may raise it | `jira-service-management::api::create-request-type`, `jira-service-management::api::delete-request-type`, `jira-service-management::api::servicedesk-get-properties-keys`, `jira-service-management::api::servicedesk-get-property`, `jira-service-management::api::check-request-type-permissions` |  |  |
| Admin: change a request type's name, group, form and statuses |  | `jira-service-management::request-types::update`: the browser worker |  |
| Admin: portal settings (name, introduction, announcement, logo) |  | `jira-service-management::portal-settings::update`: the browser worker |  |
| Admin: SLA metrics, goals and calendars |  | `jira-service-management::sla-goals::list`, `jira-service-management::sla-goals::update`: the browser worker |  |
| Admin: automation rules: list, turn on or off, edit |  | `jira-service-management::automation-rules::list`, `jira-service-management::automation-rules::set-state`: Atlassian's Automation REST API with an API token account |  |
| Admin: customer permissions, email channel, notification templates |  | The browser worker: Project settings > Customer permissions, Email requests, Customer notifications |  |
| A customer's portal password and sign-up |  |  | `jira-service-management::portal-password::set` fails with `NotPossible`: only the customer sets their password, by a link sent to their own mailbox; no API sets it, and acting as an agent in the browser cannot either |

**Counts:** 49 features: 35 through the API, 13 through another route, 1 not possible.

Every operation of Atlassian's Service Management document is a function under `jira-service-management::api::<operation>`, all 73, and so are Assets' 64 and the Operations API's 248. Two addresses of the document are left out: `/customer/skip-permission-check` and `/servicedesk/{serviceDeskId}/customer/skip-permission-check`, which Atlassian keeps for a service of its own. They share their operation ids with the public ones beside them, which are `jira-service-management::api::create-customer` and `jira-service-management::api::add-customers`.

## Prove it without an Atlassian account

`tests/stand-in.ts` is Atlassian on this machine with the fake Service Management behind it; the steps are [Jira's](https://github.com/JustYannicc/iii-workers/blob/main/workers/jira/README.md#prove-it-without-an-atlassian-account) with `service` `jira-service-management`. Run every product of the suite against one stand-in address: connect refuses a product whose sign-in differs from the suite's.

```sh
pnpm --filter connect dev
pnpm --filter jira-service-management dev
pnpm call jira-service-management::requests::list '{"ownership":"OWNED_REQUESTS","status":"OPEN_REQUESTS"}'
pnpm call jira-service-management::comments::list '{"key":"HELP-12"}'
```

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Atlassian account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Service Management is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Atlassian or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Service Management answered with an error: 404 for an unknown request, 400 for a missing field or a transition not open now, 403 for a scope or permission the person lacks | Its `status` and `reason` |
| `UnexpectedAnswer` | An answer this worker cannot read | For a change, look before sending it again: it may have happened |
| `SiteNotFound` | The site named is not one the account reaches, or it reaches several and none was named | Pass `site`, or set `default_site` |
| `NeedsPersonApproval` | The person has not approved exactly this call; nothing was sent | Ask, and call again with the same input once they did |
| `NotWhatWasApproved` | Something the call names is called otherwise now, or Atlassian did not say; `what` says which (`names.alert`), `reason` whether it `reads_otherwise` or is `unreadable`; `before` is what the change replaces, and `rest_unreadable` what it leaves out and cannot send back. Nothing was changed | Read it again and ask anew; for `rest_unreadable`, do what its `instead` says, or without one make the change in Jira or Assets itself |
| `invalid_input` | The call does not fit: a field the function does not take, a name it lacks, nothing to change, or a line too long for the person to read. Nothing was sent | Its message names the field; correct the call |
| `NotOffered` | The capability needs a route not built yet, Atlassian offers the operation to no sign-in, or the function always refuses; it says why and names the route | Tell the person; see [What asks](#what-asks-what-runs-what-refuses) |
| `NotPossible` | No route can do it for an agent; it says why and what to do instead | Its `reason` |

## Permissions

`iii-permissions.yaml` denies agents the worker's own `on-config-change` hook, the 51 functions that decide for others, `ops::get-jec-channel`, whose answer is a key, and `ops::validate-stakeholder-comms-subscriber-token`, by which tokens could be tried out. Then it lists the 3 writes that run and every read. A write it does not list asks the person or refuses. `pnpm --filter jira-service-management generate` writes it, and the same denials into agent-guard's default deny list; a test fails when either is behind.

On an engine whose approval gate gives no receipt of the person's answer, every function that asks refuses.

## Needs from Connect

- **An API token account in the Atlassian suite.** Connect now sends an `in: "basic"` key, but a suite has one sign-in kind and Atlassian's is OAuth: every service of the suite must declare the same `auth`, so an account of the `atlassian` suite cannot be a scoped API token. `packages/atlassian` already treats an account with a `secret` as a token (no site list, the site's cloud id from its public tenant_info). Needed: a suite that allows a second credential kind per account (OAuth sign-in or `in: "basic"` key), sent to the same `api.atlassian.com`. That is the route of the Automation REST API (`automation-rules::list`, `automation-rules::set-state`), which takes API tokens only. A separate service of its own suite would work today, but its accounts would not be the Atlassian accounts a person already connected.
- **A credential an answer hands out, kept in the secret store.** Creating a JEC channel answers the channel's `apiKey`; connect withholds it, so the key is lost and `ops::create-jec-channel` is refused. `assets::generate-bearer-token` answers an Assets import source's bearer token and is refused for the same reason. Needed: a service naming a field connect stores in iii's secret store when an answer carries it, answering its `secret://` reference in its place.
- **A download from a URL an answer names.** An alert attachment's answer is a temporary download URL, which reads the file by itself, so the service withholds it and the file cannot be fetched. Needed: connect fetching the file at a URL a named field of an answer holds, through `service.download`, and answering its bytes, never the URL.
- **A secret named by reference, put into a request body.** An integration's or an action's `typeSpecificProperties` may hold a webhook's headers or an API key, so no function takes them. Needed: connect replacing a `secret://` reference in a request body with the secret's value as it sends, never answering it back.
- Nothing else: bytes and downloads are on main and used, and the two headers this worker needs go in its own `api.headers`.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Service Management in the Atlassian suite: its scopes, headers and the credentials withheld, through `atlassian` |
| `src/contracts.ts`, `src/contracts/` | The contracts: shared fields and failures, the hand-written ones, attachments, Assets, the routes, those that ask (`asked.ts`), and the generated ones of all three documents (`generated.ts`, written by the script) |
| `src/site.ts`, `src/settings.ts` | Which site a call goes to; the settings |
| `src/desks.ts`, `src/requests.ts`, `src/comments.ts`, `src/approvals.ts`, `src/attachments.ts`, `src/customers.ts`, `src/assets.ts` | The hand-written handlers |
| `src/api.ts`, `src/generated-handlers.ts` | The generated functions, from `packages/atlassian`'s three tables; a handler per function that asks or refuses, written by the script |
| `src/marks.ts`, `src/marks/` | What each generated write does in the person's name, its line and why; `by-hand.ts` for those written by hand |
| `src/names/`, `src/before.ts` | What the things a call names are called now; what a change replaces |
| `src/shows/` | How a request's fields, an on-call rule, a condition or a file reads in a line |
| `src/routes.ts`, `src/impossible.ts` | The handlers that refuse with a route, or with why it cannot be done |
| `src/shapes.ts` | The shapes of answers more than one handler reads |
| `src/functions.ts`, `src/index.ts` | Everything served, and the worker |
| `scripts/generate.ts` | Writes `src/contracts/generated.ts`, its re-export in `src/contracts.ts`, `src/generated-handlers.ts`, the skill's catalog of generated functions, `iii-permissions.yaml` and this worker's part of agent-guard's default deny list |
| `tests/fake-service-management.ts` | A stand-in for Service Management's REST API, from Atlassian's published shapes |
| `tests/functions.test.ts`, `tests/api.test.ts`, `tests/generated.test.ts` | The hand-written handlers; attachments, the generated ones, sites, Assets and the routes; the generated files being current |
| `tests/examples.ts`, `tests/lines.test.ts` | A full call of every function that asks; each field of it has to change its line |
| `tests/desk-answers.ts`, `tests/approved.test.ts` | Each of them made against an Atlassian that holds what it names: approved, not approved, renamed meanwhile, or by an account that may not look people up |
| `tests/said.test.ts` | Who reads a comment, that nobody is called, what is switched off: a call that would hide it is refused |
| `tests/stand-in.ts` | The fake and an OAuth server over HTTP, for a proof on an engine |
