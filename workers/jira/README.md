# jira

Jira Cloud as functions on the engine, for any Atlassian account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect): what a person does in Jira's web app, an agent can do and see the same. Every operation Atlassian documents for Jira and Jira Software is a typed function generated from Atlassian's own OpenAPI documents (700 of them); hand-written functions sit beside them where the raw API is hard for a person or an agent to use (text instead of Atlassian Document Format, names instead of ids); and what Atlassian's OAuth API does not offer has a function too, which fails with `NotOffered` naming the route that will carry it.

Reading runs, and so does what touches only the person's own stars, preferences, columns and watching. Whatever others see, or lose, asks the person first, with a line that names the issue, the people and every value. What decides who may do what, or what several projects share, always refuses ([What asks](#what-asks-what-runs-what-refuses)).

## Install

```sh
iii call compose::add worker=connect worker=jira
```

It needs [connect](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect) on the same engine, which holds the Atlassian accounts and adds their credentials to each request.

## Quickstart

```sh
iii call jira::issues::search --json '{"jql":"assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC"}'
# { "issues": [ { "key": "PROJ-12", "summary": "…", "status": "In Progress", "url": "https://<site>.atlassian.net/browse/PROJ-12", … } ], "next_page_token": null }

# Asks the person first: Move PROJ-12 "Fix the roof" to "Done" by the transition "Finish", mailing its watchers: commenting "Shipped."
iii call jira::issues::transition --json '{"key":"PROJ-12","to":"Done","comment":"Shipped.","names":{"issue":"Fix the roof","status":"Done","transition":"Finish","seenBy":"everyone who sees the issue"}}'
# { "before": { "status": { "name": "In Progress", … } }, "key": "PROJ-12", "transition": { "id": "31", "name": "Finish", "to": "Done" } }

iii call jira::api::get-issue --json '{"issueIdOrKey":"PROJ-12","fields":["summary","status"]}'
# Jira's own answer for the issue, as its REST API documents it
```

## Configuration

Entry `default-jira` in the default Compose namespace (`jira` when started directly); a change applies to the next call, without a restart. An account is connected through connect (see Connect an account, below).

| Setting | Default | What it changes |
| --- | --- | --- |
| `console_changes` | `off` | What a click on the pages of iii's console changes in Jira [without asking for an approval](#a-click-in-the-console): `off` nothing, `small` a new comment, labels and who has it, `all` everything the page offers. Whoever may call `configuration::set` can change it |
| `default_site` | empty | The site a call uses when it names none and the account reaches several |
| `page_size` | `25` | How many a hand-written list answers when the call does not say (1 to 100) |
| `poll_seconds` | `60` | Seconds between two looks at an account while something observes its [event](#events) (30 to 3600) |
| `event_accounts` | empty | The accounts that are looked at, by their names on the Connections page; empty for every connected Jira account |
| `due_limit` | `1000` | Changes that may wait to go out before a look is held |
| `event_attempts` | `5` | Tries at a change whose delivery may have landed, before it is passed over |
| `watch_seconds` | `60` | How long the worker waits between two looks at an issue a chat watches (30 to 3600). A look is one request (2 of the 65,000 points an hour Atlassian allows an app), and one for its comments when it changed |

`pnpm call configuration::set '{"id":"default-jira","value":{"default_site":"example","page_size":25,"watch_seconds":60}}'`

## How it works

Jira is a service of the Atlassian suite. One Atlassian sign-in serves Jira, Confluence and Jira Service Management, each turned on by itself; turning one on later asks Atlassian only for what it adds. The worker holds no token. It sends every request through `connect::request`, which adds the account's token and renews it.

## Sites

One Atlassian account can reach several sites (`example.atlassian.net`). Every Jira address is `https://api.atlassian.com/ex/jira/<cloud id>/…`, so the site is part of each call, not of the account: every function but `jira::linked-items::read` and `jira::items::*` takes `site`, a site's name, address or cloud id, and without it uses

1. the `default_site` setting, when the account reaches that site;
2. else the account's only site;
3. else fails with `SiteNotFound`, which lists the sites to choose from.

`jira::sites::list` answers the sites an account reaches.

`jira::linked-items::read` has the name and shape that iii's harness asks every such worker for, so issues linked to a chat show how they stand. It takes neither `account` nor `site`: the issue's `host` picks both, asking the accounts in turn from the default one on, and a site none of the connected accounts reaches is not asked: `refused` names its issues, and those whose `key` or `kind` can't be one, each with what to change. An issue that was moved still answers to the key it was linked by. Statuses in Jira's Done category are `closed`, all others `open`, with the site's own word as `name`; one resolved as won't do, won't fix, declined, cannot reproduce or known error is called `Not planned`, a duplicate `Duplicate`. An issue no account is shown is left out; `unread` names what nobody knew while an account could not be asked or Jira failed on it, so ask again later. When no account got an answer, the call fails. It ends after 20 seconds with what it has, since the harness waits 25.

## Connect an account

The short way is [an API token](#an-api-token-instead-of-a-sign-in): two minutes, and no app. To sign in instead, whoever runs the engine first registers an app, since Atlassian lets none register itself for its REST APIs: one OAuth 2.0 (3LO) app, once, at [developer.atlassian.com](https://developer.atlassian.com/console/myapps/):

1. **Create → OAuth 2.0 integration.** Under **Permissions** add the **User identity API** (scope `read:me`) and the **Jira API** with the scopes [below](#scopes): under **Configure**, the tabs **Classic scopes** and **Granular scopes** each have their own **Edit Scopes**, and both are needed. Add the scopes of Confluence and Service Management too when those workers are used; each product's sign-in asks only for its own.
2. **Authorization → Callback URL**: the address `connect::clients::list` shows, `<public_url>/connect/callback`. Atlassian takes HTTPS only.
3. **Distribution**: turn sharing on, or only the app's owner can sign in.
4. Give connect the app on the Connections page in iii's console: **Set up the app**, the client ID and its secret, pasted; the console keeps the secret in the secret store with connect as its only reader (`connect::clients::set` is the page's alone).

Open **Connections** in iii's console. For a new account, choose **Atlassian with an app of your own** and sign in. The list that opens has the services to ask for ticked. If Jira is off for an account, choose **Choose services** in the account's menu, tick it and approve access at Atlassian. Older accounts may need to grant the additional permissions here too.

```sh
pnpm call connect::accounts::sign-in '{"service":"jira","account":"work"}'   # the link to open
```

A site whose administrator blocks user-installed apps shows "App is blocked by an admin" at consent; the administrator allows user apps or this app under **Admin → Apps → Connected apps**.

### Scopes

What a person consents to, `src/service.ts`. Classic scopes wherever Atlassian accepts them; Jira Software's boards, sprints and epics accept granular scopes only. 24 in all, with `read:me` and `offline_access`.

| Scope | Lets the worker |
| --- | --- |
| `read:jira-work`, `write:jira-work` | Read and change issues, comments, worklogs, attachments, links, watchers, votes, filters and dashboards, as the person |
| `read:jira-user` | Find people to assign, mention and share with |
| `manage:jira-project` | Change a project's settings: details, components, versions, roles, features |
| `manage:jira-configuration` | Change what a Jira administrator changes: fields, workflows, schemes, projects. Atlassian grants it to anyone; Jira checks the person's own permission on every call, so a person who is not an administrator is refused there |
| `manage:jira-webhook` | Register the webhooks an OAuth app may, its own |
| `read:`/`write:board-scope:jira-software`, `read:`/`write:`/`delete:board-scope.admin:jira-software` | Boards, backlogs, their issues and their configuration |
| `read:`/`write:`/`delete:sprint:jira-software`, `read:`/`write:epic:jira-software`, `read:`/`write:issue:jira-software` | Sprints, epics, ranking and estimation |
| `read:project:jira`, `read:issue-details:jira`, `read:jql:jira` | The granular reads Jira Software's operations ask for besides their own |
| `read:permission:jira` | Which projects the person holds a permission in (`jira::api::get-bulk-permissions`, which has no classic alternative) |

Not asked for: the DevOps scopes. Atlassian grants them to a provider app (a Connect or Forge app, or Jira's own OAuth credentials for on-premises tools), not to a person. Atlassian answers a token without an operation's scope with 401, and two in a row make connect mark the sign-in broken, so the generated functions that need one are refused before sending, with `NotOffered` naming the scope. 44 generated functions are refused, every one of them a Jira Software provider operation:

| Group | Refused | Why |
| --- | --- | --- |
| Builds | 4 | `read:`/`write:`/`delete:build-info:jira`, a provider's |
| Deployments | 5 | `read:`/`write:`/`delete:deployment-info:jira`, a provider's |
| Development information | 6 | `read:`/`write:`/`delete:dev-info:jira`, a provider's |
| Feature flags | 4 | `read:`/`write:`/`delete:feature-flag-info:jira`, a provider's |
| Remote links | 4 | `read:`/`write:`/`delete:remote-link-info:jira`, a provider's |
| Security information | 8 | `read:`/`write:`/`delete:security:jira`, a provider's |
| Operations, DevOps components | 13 | Atlassian names no OAuth scope for them: provider apps only. The atlassian package lets an operation without scopes through, so this worker refuses these itself (`src/api.ts`) |

Their route is a provider credential through connect ([Needs from Connect](#needs-from-connect)). The scopes above cover the other 656; which of those ask or refuse is [below](#what-asks-what-runs-what-refuses).

### An API token instead of a sign-in

An Atlassian account can also be an API token, which needs no OAuth app and no list of scopes. On the Connections page it is the row **Atlassian**; the sign-in is the row **Atlassian with an app of your own**. The person presses **Create API token** at [id.atlassian.com](https://id.atlassian.com/manage-profile/security/api-tokens) and pastes it with their email address and their site's address (`https://example.atlassian.net`, or just `example`). One token serves Jira, Confluence and Service Management.

- **One service, three workers.** This worker registers it with connect as `atlassian-token`, a suite of its own, since a suite has one kind of sign-in. The other two send through it, which whoever runs the engine allows in connect's environment, `CONNECT_SENDERS='{"atlassian-token":["confluence","jira-service-management"]}'`. Without that line Jira works, and the others fail with `ServiceUnavailable` saying so. `CONNECT_SERVICE_OWNERS='{"atlassian-token":"jira"}'` keeps the id this worker's from the start.
- **Which account a call means.** `account` takes a token's name like any other. Without it, the default signed-in account is used, else the default token. A name that is both is refused with `SiteNotFound`. With nothing connected, the link in `AccountNotFound` leads to the token's row.
- **It is for one site,** the one given with it, whatever `default_site` says. Requests go to that site's own address with the email address and the token as basic auth, never to `api.atlassian.com`. The site's cloud id comes from its public `/_edge/tenant_info`, which gets no credential.
- **It does what its person may do in Atlassian,** and the functions here ask, run and refuse as they do for a sign-in.
- **The plain token, not the one with scopes:** Atlassian takes a scoped one only at another address, for one product each.
- **It ends** on the day chosen when it was made, a year at most. Jira then refuses it, and the row asks for a new one.
- **A company can block tokens** for the accounts it manages; its Atlassian admin decides that.
- **On-call, alerts and status pages** (`jira-service-management::ops::*`) lie at another address and are refused unsent with `ServiceUnavailable`.
- **A removed token's records go a day later:** where an event's place was read to, and a watch, are deleted once connect has said for a day that the account is gone.

## Functions

Every function but `jira::linked-items::read` and `jira::items::*` takes `account`, the name of a connected Atlassian account (the default without it), and `site` (above). Functions that change nothing are marked `readOnly`.

### What asks, what runs, what refuses

`src/marks.ts` says for each of the 348 generated writes what it does in the person's name, and why; the 24 written by hand say it in their contracts. What the marks mean is in [person-approval](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval).

|  | Generated | By hand | Which |
| --- | --- | --- | --- |
| Runs | 9 | 10 | Starring a filter, the person's own preferences and columns, watching, a list of archived issues mailed to themselves, and filters and dashboards shared with nobody |
| Asks | 110 | 8 | Issues, comments, worklogs, links, attachments, votes, filters and dashboards and whom they are shared with, boards, sprints, epics, versions, components, plans, projects, who is in a project's role, the choices of a custom field, project templates, webhooks, the banner |
| Refuses | 229 | 6 | See below |

Jira is a team's tool: a change mails the watchers, starts automation and shows in everybody's lists, so nearly every write asks. Voting asks too: a vote is a like, and others see it. Watching runs, since it is following: Jira tells nobody, though whoever may see the watchers sees the person among them.

**What is shared with nobody runs.** `jira::filters::create`, `::update` and `::set-columns` and `jira::dashboards::*` keep to the person's private filters and dashboards.

- Before a change, Jira has to say that the thing is theirs, that it is shared with nobody, to see or to edit, and that nobody else gets a filter's issues by mail. Before something new, the person's default sharing has to be private; a dashboard that others share with the person can be copied. If Jira says otherwise, or leaves any of it out, the call fails with `AsksFirst`, which names the generated function that does the same and asks.
- Something new is sent as shared with nobody. If Jira's answer leaves out who can see or edit it, its search is asked once more; if that does not say either, the new thing is handed back and `note` says so.
- Who can see or edit a thing is read from Jira's search for a filter, and for a dashboard whenever Jira leaves it out when asked by id. That a real Jira answers `owner`, `sharePermissions` and `editPermissions` there, for filters and for dashboards, is what Atlassian documents and not proven on a real site. If it does not, these functions fail with `AsksFirst` rather than change anything.
- A filter's query is changed by `jira::api::update-filter`, which asks: an automation rule may run on the filter, act on other people's issues, and Jira does not say so.
- Jira offers no way to look and write in one step. If the person shares the thing in the moment between, an update of its name or description takes that share away again, without `before` saying so, and new columns or a gadget show to whom it was shared with.
- Atlassian does not say whether a filter the person starred keeps its star when `jira::filters::update` changes it. Not proven on a real site.
- Jira admins can see private filters and dashboards all the same. Where a gadget stands may change with its title or colour: Atlassian does not say, and the worker cannot send it.

**A call that asks carries names.** An id tells the person nothing, so the call says what each thing it names is called now, under `names`, and what is replaced or lost. Read them first; each function's contract lists the ones it wants:

```sh
pnpm call jira::api::assign-issue '{"issueIdOrKey":"PROJ-1","body":{"accountId":"5b10a2844c20165700ede21g"},"names":{"issue":"Fix the roof","people":["Ada Lovelace"]}}'
```

Once the person approved, the worker reads each name from Jira again. If one is called otherwise by then, or Jira does not say, the call fails with `NotWhatWasApproved` and nothing is changed.

- A field a function does not take is refused by its name, never dropped. Most bodies Atlassian documents for writing are the ones it answers with, so a contract lists the fields that count.
- A line holds 256 characters. People, projects, addresses and accounts stand whole; titles and texts may be cut, visibly, with their length, never inside an address: where one would be cut, the text ends before it. Behind a text the line says how many links follow in what is not shown: `(166 characters, a link follows)`. What does not fit is refused: send less at once.
- approval-gate's card shows a text of a call up to 256 characters. A call with a longer one (a description, a comment, a JQL query) needs the gate's receipt key ([signed receipts](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval#signed-receipts)): without it, it fails as `NeedsPersonApproval` even after the person said yes.
- Who may change a filter is read from Jira's search, by the filter's id, when `jira::api::update-filter` changes it: asked for by its id alone, Jira may leave them out. A filter the search does not list, or lists without them, is not changed here: the person does it in Jira.
- `<function>::describe` answers the line a call would show, without calling anything.
- A change that puts a new value in place of an old one answers `{ answer, before }`; those written by hand put `before` beside their usual answer. `before` holds the fields it changed as they were, so they can be put back; for several issues, by issue. It is null only when Jira had nothing there, and a change whose old value cannot be read is not made. There is none for what is added, taken away or deleted (the call and its line name it), nor for a new place in an order (`rank-issues`, `rank-epics`, `move-version`, `swap-sprint`), which Jira does not say. `reorder-custom-field-options` does have one: the choices beside those that moved, as the call that puts them back. With six or more of them that call is too long for the line and is refused: move them in smaller steps, or in Jira.
- A changed comment or logged time keeps who may see it. Its restriction is read once the person approved and goes back with the change, and so does the mark of an internal note; the line says `which stays visible only to "the role Developers"`. The generated ones change it by `body.visibility`, and then the line has both, who saw it and who does from now on. When Jira does not say who sees it, nothing is changed. A comment only a role or group can see carries `visible_to` in the answers of `jira::comments::*` (`role Administrators`). An internal note that is kept to a role too reads `the role Developers (internal note)`. Atlassian answers 400 to a change of who sees a reply; the restriction goes along with a new text, so Jira may refuse that for a reply under a restricted comment, and then nothing is changed.
- What Jira takes as the whole of a thing keeps what the call leaves out: a sprint (`jira::agile::update-sprint`), a web link with its picture and status, a dashboard's description, and a filter's description, query, viewers and editors (`jira::api::update-filter`). It is read first and sent back as it is. A filter shared with a role of a project, or with one the person cannot see, is changed in Jira: no call can name such a share, so one that gives the list takes it away, and the line says who loses it. `jira::api::set-actors` replaces everyone in a role on purpose: the line names whoever goes, and `jira::api::add-actor-users` lets one in alone.
- Deleting a project says how many issues go with it. The number comes from Jira's project search (`insight`), the one place Atlassian documents it, and marks as experimental. Where the search does not say it, the project is not deleted here, and a person does it in Jira. Not proven on a real site.
- A move names the transition and the status it leads to, since "Approve" and "Reject" can both lead to "Closed". A number in `to` is an id, never a name. `jira::issues::transition` with a status several transitions lead to fails with `ChoiceNotFound`, which lists them: give the id. A bulk transition is refused when its transition is another one for some of the issues, a bulk delete until it names the subtasks that go along, and `bulk-edit-dashboards` for more than one dashboard at a time.
- A comment says who reads it, in `names.seenBy`. In a project of the type `service_desk` (`jira::projects::list`) that is the customer too, and the line starts with THE CUSTOMER READS THIS: Atlassian's description makes every comment sent to Jira's own API public there, which is not proven on a real site. `jira::comments::create` therefore [adds none there](#a-comment-on-a-customers-request). In a project of the type `software`, `business` or `product_discovery` everyone who sees the issue reads it. Nothing says who does in one of any other type, such as `customer_service`, so no comment goes out there and none is changed. Changing an internal note says that it is one, and sends its mark (`sd.public.comment`) back; that Jira keeps it internal then is not proven on a real site.
- A comment goes only through the functions that say who reads it: among the `fields` or changes of an issue, or the `fields` of a move, it is refused, in whatever form.
- What two can share the name of has its id beside it: a board, a sprint, a filter, a dashboard, a gadget, a plan and its teams, a project category, a webhook, a link of a version, a custom field. Such a thing's name may be cut where a line runs out of room, the id never. Projects, and the versions and components of one project, have names of their own.
- Whomever a call names by account id and gives something has the end of that id beside their name (`"Ada Lovelace" (id …7d4ef5)`): an assignee, a new owner, a lead, who is let into a role, a team or a share, who is taken out of a role, who watches or no longer does, who is mailed. Whoever has something now and loses it (an owner before, a share) stands by name alone, but for whoever goes from a role that is replaced, and so does anybody a text mentions.
- What Jira fills in where a call is silent is in the line: that logged time moves the time left (`adjustEstimate`), whom a comment is for, that an issue's followers are mailed, what a web link is called.
- A list a change gives takes the place of the one there is: labels, components, versions, any field with several values, and a filter's columns. What the new one leaves out stands in the line, `TAKING AWAY "labels: wet"`, and in `names.dropped`, `[]` when nothing goes. A field that is emptied (`null`, or for a custom field a text without words) says what it held, also one value (`Colour (id 10023): Red`), a second step (`Region (id 10060): Germany > Bavaria`) and a text, one of more than 40 characters by its length; a label or any other of several values stands whole; of Jira's own fields with a single value, such as the due date, `before` alone has it. A custom field given a number or one choice needs `names.dropped` too, since the number can be a sprint and the choice can have had a second step: name the sprint the issue leaves (not a closed one: [only the active or future sprint can be edited](https://developer.atlassian.com/cloud/jira/software/rest/intro/)) or the choice that loses its step, else `[]`. Without it the call is refused, and the person, if they are asked at all, reads that it will be; when it is not all of what goes, nothing is changed. To add or take away single values, `jira::api::edit-issue` and `jira::api::do-transition` take `body.update` (`{"labels": [{"add": "roof"}, {"remove": "wet"}]}`), which needs none; a `set` there stands alone for its field: Atlassian does not say in which order Jira makes several changes, and a `set` can take away what an `add` puts there.
- `fields` takes no field that has an input of its own (`assignee_id`, `summary`, `project`, …), so nothing shows that is not sent.
- A choice of a custom field is added, renamed, switched off or moved with a line that says each choice old and new and the projects the field's context covers, or ALL PROJECTS. A context with more projects than a line holds is refused: a Jira admin changes it in Jira. Reading and changing them needs the global permission _Administer Jira_.
- A choice that stands under another is named with it, `Germany > Other`, and moves only among those there. Switching one off names those below it, in `names.below`: Atlassian does not say what becomes of them. A new name shows on every issue; filters, boards and rules that use the old one may stop working.
- `ALL PROJECTS` is every project without choices of its own for the field, later ones included. Choices for more than 30 projects, or more than a line has room for, are changed in Jira.
- `jira::api::save-template` has to say whether screens and workflows are copied. Atlassian applies later changes of what a template shares to every project made from it, and does not explain `LIVE` and `SNAPSHOT`. Jira's admins can use a template, and whom they let.
- `jira::api::remove-template` runs only when Jira answers the template of that key, with its name. A snapshot may name no project, and the line says so. Atlassian does not say that a deleted template can be brought back.
- `notifyUsers: false` still asks: others see the change.

**What always refuses**, unsent, with `NotOffered` naming another way:

| Refuses | How many | Instead |
| --- | --- | --- |
| Who may enter, see, do or be told what, and what several projects share: users, groups, permission, security, notification, field, screen, priority and workflow schemes, site settings, deleting or replacing a choice of a field | 165 | A Jira admin, in Jira. No agent is ever offered these; agent-guard denies them |
| Data hidden on issues, comments, projects, boards and users (`…-property`) | 20 | The app that keeps it |
| Pictures: project and issue type avatars | 6 | The person, in Jira |
| Plans changed by position, and a plan's Atlassian teams, which Jira names by id alone | 5 | The person, in Jira |
| Starting an agent on issues | 2 | The person, in Jira |
| `jira::api::archive-issues-async` | 1 | `jira::api::archive-issues`, which names each issue |
| A provider app's data (builds, deployments and the like) | 30 | [Scopes](#scopes) |

**One change on many issues** is `jira::api::submit-bulk-edit`: 1 to 100 issues by their keys, and of their fields labels added or taken off (without spaces, which Jira refuses in a label), the priority, the assignee, one option of a custom field and a date (`dd-mm-yyyy`, as Atlassian wants it there; the line has the month in words). Other fields go through `jira::api::edit-issue`, issue by issue. Replacing or clearing all labels is refused, since the line would not say which go, and so is taking the assignee off: Atlassian's text says how, its schema does not take it.

- `names.had` says what each issue has now in each field that gets another value, as in `PROJ-1 priority: Medium`. After the approval it is read again with the titles, all issues in one request each, and one issue that is otherwise stops all of it: `NotWhatWasApproved` says in `which` which one (`PROJ-7 priority`), never what it has.
- `names.fields` says what each custom field is called, behind its id: `customfield_10023: Colour`.
- Where the issues have no room in the line, it says how many and in which projects. So every call runs only once the person was shown the whole call, where each issue stands with its title and what it has.
- `sendBulkNotification` is whether Jira mails those who follow the issues, which it does unless told not to. The line says either.
- Jira does it in the background. The answer has `started` and the task as it stood right after; `jira::api::get-bulk-operation-progress` says how it ends: by their ids which issues it changed (`processedAccessibleIssues`) and which failed, with why (`failedAccessibleIssues`). Of one that is in neither nobody can tell, also of those it counts as invalid or out of the person's sight: read it again. `look` says how many of how many when Jira doesn't account for all of them. The task comes as Jira has it, and one in another form than Atlassian documents fails nothing: the change has gone out by then. `before` has each issue by its key: its `id`, the `fields` as they were, and in `already` the labels to add that it had and those to take off that it had not.
- Read the dates of the issues again once the task is complete: Atlassian's text has the day first and calls that ISO format, which has the year first.
- Not proven on a real site: how Jira reads the date, whether the times of the task are numbers, as in Atlassian's examples, or texts, as in its schema (both are taken), and whether it changes the other issues when one cannot be changed.

### Hand-written

Descriptions, comments and worklog comments are written as plain text (blank lines part paragraphs; `[~accountid:<account id>]` mentions a person, as in Jira's own markup) and read back as text; Jira's rich formatting is not shown, `[…]` stands where something has no words, such as a picture, and struck-out words read `~~so~~`. Don't write a text back with these in it: they would stand there as words. Custom fields go through `fields`, by id, in Jira's own shape; `jira::create-fields::list` says which exist.

`jira::issues::update` and `jira::comments::update` look at the text that stands there before they put another in its place, plain words (`description`, `text`) or a whole document in Atlassian Document Format (`description_adf`, `text_adf`). For a comment that is one small request more: it is read once more right before it is written, and when it is another one by then, nothing is changed. The words themselves are what the caller changes: a paragraph the new text leaves out is gone, and `before` has it. What stands there beside its words is one of three things:

- **What no line can show the person** always stays exactly as it is: pictures and files, task and decision lists, expandable sections, macros, mentions of a special kind such as `@here`. Only a document can hold it: the same nodes with the same attributes, none left out, added or repeated, in the same order. `names.kept` says it by kind and number (`["2 pictures or files"]`; a refusal has the words), the line has `keeping 2 pictures or files`, and once the person approved, both texts are compared. `PartsNotKept` means they differ, and nothing is changed. In the text the line quotes, `[…]` stands where such a part does. Adding, removing or changing one, moving one past another and changing the text inside one is done in Jira; the words around them can change, so one can come to stand elsewhere among them. That Jira takes a picture back as it handed it out is not proven on a real site; if it does not, nothing is changed.
- **Formatting that says something**: tables, panels, code blocks, quotes, status labels, a site's own emoji, struck-out, raised or lowered text (a slip mended in such words is no loss, the same done to other words is), the numbers of a numbered list, lists inside lists. So do links, dates and mentions whose address or text the new text doesn't say again, and headings and lists it doesn't keep. It goes only when `names.dropped` says so.
- **Formatting that goes along** without the call saying so: bold, italics, underline, colours, inline code and dividers; links, smart links, dates and mentions whose address or text the new text says again; headings and lists when the new text has, for at least half of their lines, a line of its own with most of its words. Numbers stay when the new text writes them (`1. Stop`). The answer names what went in `lost`.

When formatting would go that the call doesn't name, nothing is changed, and `WouldLoseFormatting` names it in `lost`. There are two ways on:

- Keep it: read the document (`jira::issues::get` with `fields: ["description"]`, under `extra`; `jira::api::get-comment` for a comment), change only the words, leave out the `text` of every mention outside such parts, since the person may have another name now, and send it whole as `description_adf` or `text_adf`.
- Let it go: `names.dropped` says what goes, in the words of the refusal, such as `["description: tables", "description: links"]` or `["text: tables"]`. The person reads it in the line (`TAKING AWAY FROM THE DESCRIPTION tables, links`; short of room `LOSING links AND 3 MORE`), Jira is asked again after the approval, and anything it does not say is still refused.

A mention stays one when the new text has it as `[~accountid:<account id>]`; written as `@Ada` it becomes plain text, which `lost` says. A description does not go through `fields`, neither here nor in `jira::issues::transition`. Other fields that hold a document (`environment`, a paragraph field of the site's own) are replaced through `fields` without a look, and the generated functions (`jira::api::edit-issue`, `jira::api::update-comment`) write what they are given: a document without the picture that is there takes it away, and neither the line nor the answer says so, though `before` has it. What was there comes back in `before`, as Jira had it.

`unchanged_since` of `jira::issues::update` takes the `updated` that was read with the issue, and the call fails with `ChangedSince` when somebody changed it since. An issue's `updated` moves with any change to it, so this can refuse although the description is the same. For a comment `names.text` does that. Jira has no write that depends on a version ([JRACLOUD-26005](https://jira.atlassian.com/browse/JRACLOUD-26005)): an edit in the moment between the look and the write is still written over.

`jira::comments::update` changes the text and leaves who sees the comment as it is. A service desk's comment that is public and kept to a role, and one kept to a group Jira names only by its id, are changed in Jira.

| Function | Does | Asks |
| --- | --- | --- |
| `jira::sites::list` | The Jira sites the account reaches |  |
| `jira::linked-items::read` | How up to 50 issues stand at once: summary and status |  |
| `jira::items::sources`, `jira::items::list`, `jira::items::read`, `jira::items::choices` | What a page of issues shows ([below](#for-a-page-of-issues)) |  |
| `jira::issues::search` | Issues by JQL, a page at a time |  |
| `jira::issues::get` | One issue, its description as text |  |
| `jira::issues::create` | Create an issue | yes |
| `jira::issues::update` | Change an issue's fields | yes |
| `jira::issues::delete` | Delete an issue for good | yes |
| `jira::issues::watch`, `jira::issues::unwatch`, `jira::issues::watch-status` | Follow one issue for this chat until it is done ([Events](#events)); stop; say how it stands | its own record only |
| `jira::transitions::list` | The transitions an issue can take now |  |
| `jira::issues::transition` | Move an issue, by transition or target status, with a comment | yes |
| `jira::comments::list` | Comments, newest first, as text |  |
| `jira::comments::create`, `jira::comments::update`, `jira::comments::delete` | Add, change, remove a comment | yes |
| `jira::worklogs::list` | Work logged on an issue, its comments as text |  |
| `jira::worklogs::add` | Log time (`1h 30m`) with a plain-text comment | yes |
| `jira::projects::list` | Projects the account can see |  |
| `jira::issue-types::list` | The issue types a project can create; `more` when Jira has more than the 2,000 that are read |  |
| `jira::create-fields::list` | The fields of a type when creating: required, kind, allowed values, and how many of those Jira gives no id for (`values_without_id`) |  |
| `jira::users::search` | People by name or email, for an account id to assign or mention; `next_start_at` when there may be more who match |  |
| `jira::attachments::download` | An attachment's file as base64, with its name, type and size |  |
| `jira::issues::start-watching`, `jira::issues::stop-watching` | The person themselves watches an issue, or stops | runs |
| `jira::filters::create`, `jira::filters::update`, `jira::filters::set-columns` | Save a filter shared with nobody, change its name or description, set its columns | runs |
| `jira::dashboards::create`, `jira::dashboards::copy`, `jira::dashboards::update` | Make, copy, change a dashboard shared with nobody | runs |
| `jira::dashboards::add-gadget`, `jira::dashboards::update-gadget` | Add a gadget to such a dashboard, change its title or colour | runs |

`add_labels` and `remove_labels` of `jira::issues::update` change single labels: what somebody else did to the others meanwhile stays. `labels` replaces all of them, and `names.dropped` says which go.

### A comment on a customer's request

An issue in a project of the type `service_desk` is a customer's request, and what is written there goes to the customer unless it is an internal note. `jira::comments::create` adds nothing there and fails with `CommentNotAdded`: `jira-service-management::comments::create` does it, by Service Management's own API, where `public` says whether the customer reads it. It needs that worker, and Service Management turned on for the account.

**This changed for callers.** Before, `jira::comments::create` made such a comment, always one the customer reads, with `names.seenBy: "the customer and everyone who sees the request"`. That call is refused now, before the person is asked. On every other issue nothing changed.

A comment that goes with a move (`jira::issues::transition`) or through `jira::api::add-comment` still goes to the customer, says so in `names.seenBy`, and its line starts with it. Changing a comment that is there is as it was.

An issue somebody made in such a project without a request type may be none for Service Management, which then answers 404, and nothing is added. The person writes it in Jira. Not tried on a real site.

### For a page of issues

`jira::items::*` gives a page what it shows, over every site the connected accounts reach. No field is named for Jira, so that a page can show the items of other services the same way ([`item-pages`](https://github.com/JustYannicc/iii-workers/tree/main/packages/item-pages) has the shapes). What Jira does not say is left out.

| Function | What it does | Requests to Jira |
| --- | --- | --- |
| `jira::items::sources` | The sites, once for each account that reaches them, with the person's saved filters as `views` | one for each, then none for five minutes |
| `jira::items::list` | Issues over every site and any projects, a page at a time | one for each source. Three where a project or an issue of the question is not there for the account: Jira refuses all of the query then, its parser says which it was, and the rest is asked for. More than one page only where all of the first was given already, as after a bulk change |
| `jira::items::read` | One issue whole: text, newest comments, ties, and in `can` what the account can do now | 6: the issue, its comments, what the account may do, its web links, its moves, and once more the fields the moves demand, where they demand some. 7 where Jira does not say with the issue what kind of project it is in, kept for a day. An earlier part of the comments is 1, and the issue again when it was read more than five minutes ago or changed since |
| `jira::items::choices` | People or labels to choose from | one for each site, then none for five minutes; three where a project is not there for the account |
| `jira::items::change` | One change that `can` offered, on the person's click. Only iii's console may call it ([below](#a-click-in-the-console)) | what the function behind it takes, and one for each person it gives the issue to or mentions |
| `jira::items::clicks` | What was changed from the console through it, the newest first, without what was written. Only iii's console may call it ([below](#a-click-in-the-console)) | none |

The sites an account reaches are asked for at most once a minute beside that.

- What was read is kept in memory for everybody: five windows with the same list are one request. A list is read again after two minutes at the earliest, an issue after 25 seconds, unless `fresh` is given or something changed. A page needs no timer of its own: `jira::items::on-change` says when to read again.
- **A list can show the state before a change for a few seconds to minutes,** since [Jira's search is behind](https://developer.atlassian.com/cloud/jira/platform/search-and-reconcile/). A list that is asked for less than a minute after a change from here is therefore kept for five seconds only, and `refresh_after_ms` is shorter. `jira::items::read` is never behind.
- What could not be read is in `problems`, by account or project, beside what could. When Jira does not answer, or says to wait, the last answer comes with `late`. "Too many requests" holds for that account on that site until the time Jira names. What an account may no longer see is forgotten, and does not come back as an older answer. How much of a limit is left Jira says only as "less than a fifth", so lists don't stop before it is used up. The search for people has a limit of its own, for everybody on the site together: when it is reached, lists go on.
- A list waits 20 seconds for its answers at most, however many sites it asks, and so do an issue and the names to choose from. While one of several sites gives no answer, its rows can be missing between the others'; `problems` says so. At the end of the others `next` is the cursor that was sent: ask for that part again later, and its rows come. What comes beside the issue is waited for 8 seconds and is named in `unread` when it does not come, what the account may do in `problems`: then nothing is offered. The comments are waited for as long as the issue.
- Several sites: a project is asked only of the site it is on. With more than one, or while an account's sites are not known, name it `example.atlassian.net/SHOP`; without the host it could be on either, so neither is asked.
- What somebody searches for, an issue's key too, goes to every site that is asked. With `places` a key goes only to the site that has its project among them. A project on a site that is not among the chosen `sources` is a line in `problems`.
- What somebody gives as a filter or a search stands in the JQL in quotes, and is never a part of the query itself. A search is for words: the signs Jira's text search has a meaning for are left out. Checks, reviews, drafts and "merged" Jira does not have: such a question is in `unsupported`, and no rows come.
- A saved filter (`view`) is run by its number, on its own site alone, with the order of the list and not its own. Without `state` it has closed issues too.
- `state` is open or closed by the category of the status, with the site's own word for it as `name`. An issue that moved to another project is found under its old id, and answers with its new one; `ref` is the same for both.
- The text and the comments are Jira's own documents (Atlassian Document Format), as JSON. A comment that is internal, or kept to a role or a group, says `hidden`.
- On a customer's request `comment` names `jira-service-management::comments::create` and needs `public` besides the text, with "Internal note" and "Reply to the customer" to choose from and neither chosen beforehand. Whether an issue is one is the type of its project, which Jira says with the issue. Where Jira does not say it, or names a type nobody knows the readers of, the comment is `blocked` and says so.
- `move` has a choice for each transition that is possible now, with the fields Jira demands for it and the issue does not hold yet: a list of values, a number, a date, a text, a comment where only colleagues read it, or the assignee. A move that demands anything else is `blocked`, and says what for. A field that Jira says it has a default for is not asked for.
- A title is changed only while nobody changed the issue since it was read. A text is offered to be changed only where plain words keep all it says; otherwise `blocked` says what would be lost. Blanks at the end of a line and empty lines at the end of the text may go, and an emoji becomes the same sign as text.
- Whatever others see needs the person's approval of exactly that call, and a page can't ask for it yet: those actions are listed `blocked` with `needs_approval`. Watching an issue runs. When a page can ask, it adds the name of whom an issue is given to (`names.people`); every other name is there. Once the person turned that on, those actions are [clicks](#a-click-in-the-console) instead.
- Pull requests are there only as far as Jira itself has them as web links. What only its development panel shows has no public API. Whoever may change the issue can write such a link, so its title says the host unless that is github.com or gitlab.com.
- What the account may do is Jira's word for the issue. An archived project is not told apart.
- People to choose from are those Jira finds among the first thousand it looks at, so there may always be `more`: search by name. Somebody without a name is not among them, since nobody could approve giving them an issue.

### A click in the console

With the setting `console_changes` at `all` or `small`, which is `off` by itself, a click on the issues page of iii's console changes things in Jira without an approval of its own. Every action that would be `blocked` with `needs_approval`, with `small` only [the small ones](#small-changes), then names `jira::items::change`, and its fixed input is `{ do, fixed }`. The page sends what somebody fills in beside them:

```json
{
  "do": "edit",
  "fixed": {
    "account": "work",
    "site": "example.atlassian.net",
    "key": "PROJ-1",
    "names": { "issue": "Fix the roof" },
    "unchanged_since": "2026-12-08T10:00:00.000+0100"
  },
  "summary": "Fix the roof before spring"
}
```

- **The same change.** Each `do` stands for one function that asks. It is read by that function's contract and runs the code that function runs after its approval, so it is checked and fails the same way. A field in `fixed` counts, whatever was filled in under its name. The page knows whom somebody chose only by an id, so the names of those people (`names.people`) are read from Jira here.
- **No more than it says.** A `do` takes only its own fields, and nothing else can be done this way: no function by its id, no request of the caller's own.

| `do` | The function behind it | Asked once more on the page |
| --- | --- | --- |
| `comment`, `edit_comment` | `jira::comments::create`, `jira::comments::update` | no |
| `delete_comment` | `jira::comments::delete` | yes |
| `edit`, `labels`, `assignees` | `jira::issues::update` | no |
| `move` | `jira::issues::transition` | yes: a move can close the issue, and there may be no way back |

- **A move** sets only the fields that very transition demands and the issue holds nothing in, asked of Jira again right before. Any other is refused by its name, and a move that is no longer offered with `changed`.
- **On a service desk's request** a new comment is no click: it goes through `jira-service-management::comments::create`, whose approval says whether the customer reads it, and stays `blocked` with `needs_approval` here. Where Jira does not say what kind of project it is, the action is `blocked` too, and a call adds nothing. **A move takes no comment** in either of the two, since a move cannot say who reads it: one that demands a comment is `blocked` there.
- **Who may call it.** Only a page of the console. Another worker, an agent's chat, `mcp-apps`, `approval-gate`, `iii call` and the worker itself are refused, and so are a call through an observer, one with any metadata, one without a name, and every call while the engine does not say who made it. **The engine says that a page of the console called, not which one or who sat at it. Choose `all` only where nobody else can connect to the engine.**
- **What was changed from the console** the worker writes down before it makes the change, in a scope of its own in iii's state worker (`jira.clicks`), and `jira::items::clicks` answers it, for a page alone: which change, of what, when, and whether Jira took it, the newest 200. Never what was written, nor a title. What cannot be written down is not done (`unavailable`). So you can look at what was changed.
- **What stays of it.** The call's wide event has `change`: `do`, the site, the issue's key and a comment's id once the function's contract read them, for a move the ids of the fields it set, and for one that failed `failed` with the failure's name and `code` or `status`. Its time and `outcome` stand beside it. No text, title or description is on it. The engine keeps its newest 1,000 log records, for an hour. For longer, run [events](https://github.com/JustYannicc/iii-workers/tree/main/workers/events), which keeps wide events and searches them.
- Agents are denied it by name, in `agent-guard`'s default list and in `iii-permissions.yaml`. approval-gate never holds it.

#### Small changes

With `small` these alone are clicks, by their exact names in `src/contracts/items-click.ts`: `comment`, `labels` and `assignees`. Everybody sees them, and each can be taken back. Everything else stays `blocked` with `needs_approval`, and a call for it is refused. No setting adds to the list. Right before a small change the worker looks whether it may be made by a click alone:

- **It starts nothing**, as far as Jira says. Needs an approval: a line that begins with a slash, a dollar sign or an exclamation mark and a word, blanks before it or not, as bots read commands, and everybody it names, in the text or as the assignee, whose `accountType` is not `atlassian`: an app, or a customer. What an automation of the site listens to beyond that, nobody here can know. More than ten names are not looked up, and need one too.
- **The item is as it was shown:** the same key, and in the status the page showed it in (`state_shown` in `fixed`). Otherwise, and where a call does not say how it was shown, nothing is changed (`changed`).
- **Not too many.** After twenty within ten minutes each needs an approval for an hour. Going on makes that no longer.

### Generated: every documented operation

`jira::api::<operation>` for each of the 595 operations of the [Jira platform REST API v3](https://developer.atlassian.com/cloud/jira/platform/rest/v3/) (299 reads), and `jira::agile::<operation>` for each of the 105 of [Jira Software](https://developer.atlassian.com/cloud/jira/software/rest/) (53 reads): 61 for boards, backlogs, sprints and epics, 44 for the DevOps provider APIs. `<operation>` is Atlassian's operationId in kebab case: `getIssue` is `jira::api::get-issue`, `getAllSprints` is `jira::agile::get-all-sprints`. The input is the operation's documented path and query parameters by their documented names, `body` for a JSON body, `files: [{ base64, content_type, name }]` for an upload; `file: { base64, content_type }` for an operation that takes an image's bytes (an avatar). The answer is Jira's JSON in its documented shape, read leniently: nothing is required and any value may be null, and an answer in another form than Atlassian documents is passed on as it came, so a change that went out never reads as failed for its answer. A query parameter Atlassian documents as an object takes text, and a list Atlassian takes as the name repeated is sent that way. A path value that is empty, `.` or `..` is refused unsent. Reads, and the POSTs that only search, are `readOnly`.

Some writes Jira only begins, and works on in the background: `jira::api::delete-project-asynchronously` is one, `jira::api::submit-bulk-edit` another, with a task of its own sort. They answer `started: true` with the task as it stood right after, which is not that it is done: `finished` says whether the task is complete, and `look` which function says how it ends, with the `task_id`: `jira::api::get-task`, or `jira::api::get-bulk-operation-progress` for a bulk edit. It can take minutes, so do not send it again meanwhile. `started: "likely"` without a `task_id` means that Jira answered as it does when it begins, and nobody can tell more: look whether what was to change has changed. A task that failed by then is the failure `TaskFailed`, and part of it may be done; one that is complete with errors says so in `look`. Which address a real Jira gives for its task is not proven on a real site.

Find one with `engine::functions::list` and filter by prefix, or read Atlassian's reference for the operation's name:

```sh
pnpm call engine::functions::list '{}' | grep 'jira::api::.*worklog'
pnpm call jira::api::link-issues '{"body":{"type":{"name":"Blocks"},"inwardIssue":{"key":"PROJ-1"},"outwardIssue":{"key":"PROJ-2"}},"names":{"inward":"Fix the roof","outward":"Paint the door"}}'
pnpm call jira::agile::move-issues-to-sprint-and-rank '{"sprintId":7,"body":{"issues":["PROJ-1"]},"names":{"issues":["Fix the roof"],"sprint":"Sprint 7"}}'
```

An attachment's bytes come from `jira::attachments::download`, with its name and size; the generated `jira::api::get-attachment-content`, its thumbnail and the avatar images answer the file's bytes through connect's download too.

An answer says `blanked: true` when something in the file was changed on the way, so it is not byte for byte what Jira sent.

### Not offered yet: their routes

What a person can do in Jira and Atlassian's OAuth API cannot is a function all the same, under the name it keeps once a route is built. Today each fails with `NotOffered` (`capability`, `reason`, `route`) and sends nothing to Jira.

| Function | Writes | Route |
| --- | --- | --- |
| `jira::issues::export` |  | iii's browser worker on the issue search: Export (CSV, Word, XML, printable) |
| `jira::issues::redact` | yes | A call through an [API token account](#an-api-token-instead-of-a-sign-in), not built: `POST /rest/api/3/redact`, Atlassian's for basic authentication only |
| `jira::reports::get` |  | Browser worker: the board's Reports. The API lists a board's reports, not their figures |
| `jira::boards::set-columns` | yes | Browser worker: Board settings > Columns. The API reads a board's configuration only |
| `jira::filters::subscribe` | yes | Browser worker: the filter's Subscribe |
| `jira::notifications::list` |  | Browser worker: the bell. Atlassian's notification inbox has no public API |
| `jira::preferences::set-language` | yes | The person, in their Atlassian account: [Account preferences > Language](https://support.atlassian.com/atlassian-account/docs/manage-your-language-preferences/). Atlassian's documentation has `PUT /rest/api/3/mypreferences/locale` as removed since 16 February 2026 |
| `jira::automation::rules::list`, `jira::automation::rules::run`, `jira::automation::rules::set-enabled` | run and set-enabled | A call through an API token account, not built, on Atlassian's [Automation REST API](https://developer.atlassian.com/cloud/automation/rest/), which refuses OAuth 2.0 and Forge apps |

An API token route is a call this worker does not make yet, only for accounts that are [a token](#an-api-token-instead-of-a-sign-in). A browser route needs the account signed in to Atlassian in the browser worker's profile, once, by a person; nothing here signs in.

## Events

| Event | Reports |
| --- | --- |
| `jira::on-issue-changed` | An issue the account reported, is assigned or watches, on any of its sites. `kind` is `created`, `done` (moved to a status in Jira's done category), `status_changed` (moved to any other, reopening included), `commented`, or `changed` for anything else that moves Jira's change time, such as a field, a worklog or an edited comment |

It carries `account`, `site` (the cloud id), `issue_id` (numeric; it stays when the issue moves to another project, which its key does not), `at` (Jira's time of the change, in UTC) and `event_id`. `by_account` says whether the account itself created or last moved the issue, or wrote every new comment; it is left out for `changed`, since Jira's search does not say who did. `commented` comes with `comment_id`, the newest new comment, by somebody else if any of them is. No event carries a key, a summary, a text, a status name or a person: `jira::issues::get` takes `issue_id` as its `key`, with `site` and `account`.

```ts
worker.registerFunction("triage::on-comment", async ({ input }) => {
  await triage(input.account, input.site, input.issue_id, input.comment_id);
  return null;
});
worker.observe(
  {
    function_id: "jira::on-issue-changed",
    filters: {
      "input.kind": { $eq: "commented" },
      "input.by_account": { $eq: false },
    },
    capture: ["input"],
  },
  "triage::on-comment"
);
```

Jira's [webhooks](https://developer.atlassian.com/cloud/jira/platform/webhooks/) need an address Jira can reach, so the worker asks every `poll_seconds`, only while something observes the event. `jira::on-issue-changed::poll` is that look; call it to look now.

| Requests a look | When | [Points](https://developer.atlassian.com/cloud/jira/platform/rate-limiting/) |
| --- | --- | --- |
| 1 search per site: `reporter`, `assignee` or `watcher` is `currentUser()`; and about 1 more for each further 15 to 20 issues changed in the last ten minutes | always | 1, and 1 for each issue changed in the last ten minutes |
| 1 for the status moves of all issues found, up to 3 where there are more than 10,000 moves, and once more when Jira could not answer | something changed | 1, and what Jira counts for the moves |
| 1 for the newest comments of each issue that was neither created nor moved | such an issue | 1, and 1 for each of up to 5 comments |

A quiet site takes 60 points an hour at 60 seconds, and a changed issue about 20 more in all, of the 65,000 an hour Atlassian gives an app for all its accounts and sites together. Beside that, the list of the account's sites is asked for about once a minute. After an absence the issues are read on page by page, oldest change first, about 65 requests a minute while it lasts. When Jira refuses with 429, that account waits as long as its `Retry-After` asks, and longer after each refusal in a row, up to 30 minutes; the others go on. Any other failure of one site holds up only that site, which goes on from where it stood (`site_failed` on the look's wide event).

What a subscriber may rely on:

- **At least once.** The place in `state` moves only after every change behind it was sent: act once per `event_id`. It is the account, the site, the issue and Jira's own time of the change, the same in every copy of the worker.
- **One event for what happened between two looks.** `kind` is the most of it, in the order `done`, `created`, `status_changed`, `commented`, `changed`: an issue moved and commented on within the minute comes once, as `status_changed`, and one that was done and taken back as `status_changed` too. Moved from one done status to another, it is `done` again. A move or a comment Jira would not tell about comes as `changed`, and so does what a look had no time left to ask about: it asks for 45 seconds. A look whose changes could not all be sent asks again, so an issue that changes meanwhile can come as `created`, `done`, `status_changed` or `commented` twice, under two ids.
- **It can be minutes late.** Jira's search shows a change after ["a few seconds to minutes"](https://developer.atlassian.com/cloud/jira/platform/search-and-reconcile/), later after a bulk change, so every look reads the last ten minutes again. A change that takes Jira longer than that to show is missed when nothing else happens to the issue.
- **What is not reported.** A first look starts from now, and so does a site the account comes to reach. An issue that was deleted, archived with its project or taken out of the account's sight, or that it no longer reports, is assigned or watches, leaves Jira's search without a word. What moves no change time is not seen, which includes coming to watch an issue. Mentions alone do not count. Where a site refuses the question about watched issues, those are left out (`watched_left_out`), the others are reported, and each look takes a second search there.
- **While nothing observes, nothing is lost:** the first subscriber back gets each issue's last change since. While others observe, one that is away misses what they got.
- **An account is a person at Atlassian.** When its name is given to another, the event starts from now there (`account_changed`). Renamed, it starts from now under its new name. One that needs a person to sign in is left out until they did, then goes on from where it stood. An API token account is looked at on its own site.
- **Gone with the account.** The places and what is due behind them are deleted from `state` when the person removes the account on Connections, through [`removed-accounts`](https://github.com/JustYannicc/iii-workers/tree/main/packages/removed-accounts). They hold ids and times. What is kept of a watch goes the same way, after a last event (`stopped_because: "unreadable"`) to whoever still observes it.
- **Bounded.** A change the engine refused stays due until it goes out; one that may have been sent is tried `event_attempts` times, then passed over with `gave_up`. While `due_limit` changes wait, the look is held and says `due_full`. An issue that cannot be read is named under `unreadable` and passed over. An account on so many sites, or with so much changed on them, that one look does not do for all has the rest looked at next time (`sites_left`).

`live/events.ts` proves it on a scratch engine against Jira sites in memory: changes in two accounts and at three sites, and around a restart of the worker, each once, with no word of theirs in an event, the engine's logs or what is kept. How Jira behaves is from Atlassian's documentation and, for the times of a bulk changelog (milliseconds, where the documentation has a date), from what other projects report; no connected account was used.

For a page there is `jira::items::on-change`, with the ids of issues to read again (`items`), their projects (`places`) and `by`: `worker` for a change made through this worker, told at once and also when Jira did not say whether it was made, `service` for one seen on Jira. An observer may give args: `places` (`[{ host, scope }]`) for some projects only, else what the connected accounts reported or are assigned, and `kinds`. While something observes it, the worker looks, so that a page needs no timer (`watches` in `jira::items::sources`).

What somebody has open goes into `ids` (at most 50, as `jira::items::list` gives them): each is read again when `jira::items::read` said to ask again (`refresh_after_ms`: a minute, a quarter of an hour once it is done), once however many observe it, and told when the answer is another one. It is compared with the last answer that was given out, so nothing is lost between a page's read and its observer. An observer with `ids` alone hears of those only and no list is looked at for it; with `places` or `kinds` too, of both. An hour with one issue open and nothing happening is some 300 requests. With more than 20 open in all, each is read less often, and past 200 the rest is not looked at.

The lists are looked at every two minutes, and a minute after a change from here, when Jira's search is taken to know it: one search a site for all that is observed there, by the first account, and one for each other account that shows a project the first does not see, or whose own issues are observed. Up to three more where more than 25 issues changed, and two more in every round for an account that is not shown an observed project. What a look can't see: an issue that was deleted, given to somebody else or moved out of the project leaves the search without a word, and what others change before the first look, seconds after somebody began to observe, counts as known where no list was read just before: else that look begins where the list was read. Every write of this worker that can concern an issue is told, and so is a change a watch sees; none that Jira refused. Several can come for one change: wait a moment, then read once. When Jira stops answering for something a page has, or asks to wait, there is one call, and one more when it answers again; in between the page is given the last answer, with `late`. During an outage one open issue a minute tries for all of its site; when it gets an answer, the others are read. A list whose own question goes on failing while the look works is told of less and less often, every 15 minutes at the least. There is also one, without `items` and `places`, when the accounts or their sites are others, as after a person signed in again. Whoever reads after a call needs no `fresh`: nothing read before it is given out any more, but for what has just brought the change to light. Only a list can still be behind then, as Jira's search is: one that was read within a minute of a change, made from here or found by an open issue's own look, is told of once more when that minute is over, however busy the site is meanwhile, so that an issue which was deleted leaves it too. An event without `items` means that it is not known which, one without `places` that it is not known where.

A watch follows one issue for one chat, until it is done:

| Event of a watch | Reports |
| --- | --- |
| `jira::issues::on-event` | An issue one chat watches (`jira::issues::watch`) changed, or its watch ended: `watch_id`, `items`, `final_event`, `stopped_because`, `snapshot` (ids, state and day) and `event_id`. Each item has its own `event_id` and a `kind`: `status_changed`, `assigned` (to the account), `commented` (by somebody else), `rescheduled` (another due date), `priority_changed`, and at the end `done` (its status is in Jira's done category) or `gone` (deleted, or out of the account's reach) |

Choose a `watch_id`, observe the event filtered on `input.watch_id`, then call `jira::issues::watch` with it, the issue and `expires_at`. An event never says a summary, a comment, a person or a site's address: read them with `jira::issues::get` and `jira::comments::list`. An event can come twice, so act once per item. The account's own comments are no news, nor are labels, a new summary, a sprint or a rank. Comments alone, ten events in a row, end the watch as `no_progress`. News waits while nobody observes; an hour of that ends the watch. What a watch found and never told is `untold` in `jira::issues::watch-status`, and in the answer of the `jira::issues::watch` that starts it again.

## Jira Cloud, measured

What a person does in Jira Cloud's web app, feature by feature, and how this worker does it: **through the API** (the functions named), **through another route** (the route named, with a function where a person would ask for it), or **not possible** (why). 73 features: 54 through the API, 18 through another route, 1 not possible.

### Issues

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| Create an issue, a subtask | `jira::issues::create` (`parent`), `jira::api::create-issue`, `jira::api::get-create-issue-meta-issue-types` |  |  |
| Create many at once (CSV import's result) | `jira::api::create-issues` |  |  |
| View an issue, its rendered fields | `jira::issues::get`, `jira::api::get-issue` (`expand: renderedFields,names`) |  |  |
| Edit fields: summary, rich description, labels, components, versions, priority, dates, estimates, flag, custom fields | `jira::issues::update`, `jira::api::edit-issue`, `jira::api::get-edit-issue-meta` |  |  |
| Transition | `jira::issues::transition`, `jira::transitions::list`, `jira::api::do-transition` |  |  |
| Assign | `jira::issues::update` (`assignee_id`), `jira::api::assign-issue`, `jira::api::find-assignable-users` |  |  |
| Comment: add, edit, delete, rich text | `jira::comments::*`, `jira::api::add-comment`, `jira::api::update-comment` (ADF) |  |  |
| Mention someone | `[~accountid:…]` in any hand-written text; an ADF `mention` node through `jira::api::add-comment` |  |  |
| See an issue's attachments, delete one | `jira::api::get-issue` (`fields: attachment`), `jira::api::get-attachment`, `jira::api::remove-attachment` |  |  |
| Attach a file | `jira::api::add-attachment` (`files` as base64; `X-Atlassian-Token: no-check` is in the service's headers) |  |  |
| Download or preview an attachment | `jira::attachments::download` |  |  |
| Link issues, web links | `jira::api::link-issues`, `jira::api::get-issue-link-types`, `jira::api::delete-issue-link`, `jira::api::create-or-update-remote-issue-link` |  |  |
| Watch, unwatch, see watchers | `jira::issues::start-watching`, `jira::issues::stop-watching`; for somebody else `jira::api::add-watcher`, `jira::api::remove-watcher`, `jira::api::get-issue-watchers` |  |  |
| Vote | `jira::api::add-vote`, `jira::api::remove-vote`, `jira::api::get-votes` |  |  |
| Log work, edit or delete a worklog | `jira::worklogs::add`, `jira::worklogs::list`, `jira::api::update-worklog`, `jira::api::delete-worklog` |  |  |
| History | `jira::api::get-change-logs` |  |  |
| Clone | `jira::api::get-issue`, then `jira::api::create-issue` with its fields, then `jira::api::link-issues` with type Cloners |  |  |
| Move to another project or type | `jira::api::submit-bulk-move`, `jira::api::get-bulk-operation-progress` |  |  |
| Archive, restore (Premium) | `jira::api::archive-issues`, `jira::api::unarchive-issues` |  |  |
| Delete | `jira::issues::delete`, `jira::api::delete-issue` |  |  |
| Share by email | `jira::api::notify` |  |  |
| Bulk change: edit, transition, watch, delete | `jira::api::submit-bulk-edit` for a few kinds of field, `jira::api::edit-issue` issue by issue for the others, `jira::api::submit-bulk-transition`, `jira::api::submit-bulk-watch`, `jira::api::submit-bulk-delete` |  |  |
| Redact a passage (Premium) |  | `jira::issues::redact`, an API token account |  |
| Run a manual automation rule on it |  | `jira::automation::rules::run`, an API token account |  |
| Development panel: branches, commits, pull requests |  | Browser worker on the issue; JQL `development[pullrequests].open > 0` finds such issues now. Jira's dev-status API is internal |  |
| Atlassian Intelligence: summarize, suggest |  | Browser worker on the issue, on a site with it turned on. An agent can summarize from `jira::comments::list` itself |  |

### Search and filters

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| Search: quick, basic, JQL; count | `jira::issues::search`, `jira::api::search-and-reconsile-issues-using-jql`, `jira::api::count-issues` |  |  |
| JQL autocomplete, check a query | `jira::api::get-auto-complete-post`, `jira::api::parse-jql-queries` |  |  |
| Recent issues, Your work | `jira::issues::search` with `issuekey in issueHistory()`, `assignee = currentUser()` |  |  |
| Save, edit, delete a filter; my and starred filters | `jira::filters::create`, `jira::filters::update`; `jira::api::create-filter`, `jira::api::update-filter`, `jira::api::delete-filter`, `jira::api::get-my-filters`, `jira::api::get-favourite-filters`, `jira::api::get-filters-paginated` |  |  |
| Star a filter | `jira::api::set-favourite-for-filter` |  |  |
| Share a filter, default sharing | `jira::api::add-share-permission`, `jira::api::delete-share-permission`, `jira::api::set-default-share-scope` |  |  |
| Change a filter's owner | `jira::api::change-filter-owner` |  |  |
| A filter's columns | `jira::filters::set-columns`, `jira::api::set-columns` |  |  |
| Subscribe to a filter |  | `jira::filters::subscribe`, browser worker |  |
| Export results: CSV, Word, XML, print |  | `jira::issues::export`, browser worker |  |

### Boards, backlogs and sprints

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| Find a board, see its issues | `jira::agile::get-all-boards`, `jira::agile::get-issues-for-board-jsis` |  |  |
| Create or delete a board | `jira::agile::create-board`, `jira::agile::delete-board` |  |  |
| Board features: sprints, backlog, estimation | `jira::agile::get-features-for-board`, `jira::agile::toggle-features` |  |  |
| Read a board's settings and quick filters | `jira::agile::get-configuration`, `jira::agile::get-all-quick-filters` |  |  |
| Change columns, swimlanes, card layout, quick filters, working days |  | `jira::boards::set-columns`, browser worker (Board settings) |  |
| Backlog | `jira::agile::get-issues-for-backlog-jsis`, `jira::agile::move-issues-to-backlog` |  |  |
| Rank | `jira::agile::rank-issues` |  |  |
| Create, edit, start, complete, delete a sprint; move issues into one | `jira::agile::create-sprint`, `jira::agile::partially-update-sprint` (`state`), `jira::agile::delete-sprint`, `jira::agile::move-issues-to-sprint-and-rank`, `jira::agile::get-issues-for-sprint-jsis` |  |  |
| Epics: their issues, move issues to one | `jira::agile::get-epics`, `jira::agile::get-issues-for-epic-jsis`, `jira::agile::move-issues-to-epic` |  |  |
| Estimate on a board | `jira::agile::estimate-issue-for-board` |  |  |
| Timeline: dates and dependencies | `jira::api::edit-issue` (start and due dates), `jira::api::link-issues` |  |  |
| Plans (Premium) | `jira::api::get-plans`, `jira::api::create-plan`, `jira::api::duplicate-plan`, `jira::api::archive-plan`; changing one is done in Jira |  |  |
| Reports: sprint, burndown, burnup, velocity, cumulative flow, control chart |  | `jira::reports::get`, browser worker; `jira::agile::get-reports-for-board` lists them |  |

The lists of issues whose names lack `-jsis` (`jira::agile::get-issues-for-board` and seven more) stop working on 30 January 2027, by Atlassian's documentation.

### Dashboards and gadgets

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| Find and view dashboards | `jira::api::get-dashboards-paginated`, `jira::api::get-dashboard`, `jira::api::get-all-gadgets` |  |  |
| Create, edit, share, copy, delete a dashboard | `jira::dashboards::create`, `jira::dashboards::update`, `jira::dashboards::copy`; `jira::api::create-dashboard`, `jira::api::update-dashboard`, `jira::api::copy-dashboard`, `jira::api::delete-dashboard` |  |  |
| Add, configure, move, remove a gadget | `jira::dashboards::add-gadget`, `jira::dashboards::update-gadget`; `jira::api::add-gadget`, `jira::api::update-gadget`, `jira::api::remove-gadget`; what it draws and where it stands is set in Jira |  |  |
| What a gadget draws |  | Browser worker on the dashboard; most gadgets draw a filter, which `jira::issues::search` reads now |  |

### Projects

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| Find projects | `jira::projects::list`, `jira::api::search-projects` |  |  |
| Create a project | `jira::api::create-project` |  |  |
| Details: name, key, lead, category, default assignee, avatar | `jira::api::update-project`; the picture is changed in Jira |  |  |
| People and roles | `jira::api::get-project-roles`, `jira::api::add-actor-users`, `jira::api::set-actors` |  |  |
| Schemes: permissions, notifications, issue security |  | A Jira admin, in Jira: they decide who may see and do what. `jira::api::get-notification-scheme-for-project` and the other reads show them now |  |
| Issue types, fields, screens, workflows |  | A Jira admin, in Jira: several projects share them. `jira::api::get-fields`, `jira::api::get-workflows-paginated` and the other reads show them now |  |
| Components | `jira::api::create-component`, `jira::api::update-component`, `jira::api::delete-component`, `jira::api::get-project-components-paginated` |  |  |
| Versions and releases: release, archive, merge, reorder, release notes' issues | `jira::api::create-version`, `jira::api::update-version` (`released`, `archived`), `jira::api::merge-versions`, `jira::api::move-version`, `jira::api::get-version-related-issues` |  |  |
| Project features (team-managed) | `jira::api::toggle-feature-for-project` |  |  |
| Archive, restore, delete a project | `jira::api::archive-project`, `jira::api::restore`, `jira::api::delete-project-asynchronously` |  |  |

### Notifications and personal settings

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| Who am I, what may I do | `jira::api::get-current-user`, `jira::api::get-my-permissions` |  |  |
| Preferences: keyboard shortcuts, autowatch, default sharing | `jira::api::get-preference`, `jira::api::set-preference`, for the keys Atlassian's document names and no other; `jira::api::set-default-share-scope` for sharing |  |  |
| Language |  |  | The person sets it in their Atlassian account, for every Atlassian app; Atlassian took the address away, and `jira::preferences::set-language` says so. `jira::api::get-locale` reads it |
| The notification inbox |  | `jira::notifications::list`, browser worker |  |
| Email notification settings |  | Browser worker: Personal settings > Notifications. By Atlassian's document the older keys `jira::api::set-preference` takes (`user.notifications.watcher`, `.assignee`, `.reporter`, `.mentions`) have no effect on them any more |  |
| Profile: name, picture, time zone |  | Browser worker on the Atlassian account's profile; it is the Atlassian account's, not Jira's |  |
| Password, two-step verification, API tokens |  |  | Atlassian asks for the person's own second factor at each change, which no worker holds, and an agent should not hold |

### Automation and reports

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| See automation rules, their audit log |  | `jira::automation::rules::list`, an API token account on the Automation REST API; the audit log through the browser worker |  |
| Turn a rule on or off |  | `jira::automation::rules::set-enabled`, an API token account |  |
| Create or edit a rule |  | An API token account: the Automation REST API's `POST /rule`, `PUT /rule/<id>` |  |

Reports are under Boards.

### The operations left out of the generated functions

Atlassian's Jira platform document has 35 more operations that `openapi/sources.json` leaves out; Jira Software's leaves out none.

**28 are what a Connect or Forge app does for itself**, with its own credential, not what a person does. Each group, and whether a person would want it:

| Group | Operations | A person? |
| --- | --- | --- |
| An app's custom field values | `updateMultipleCustomFieldValues`, `updateCustomFieldValue` | No: a person sets a field through `jira::api::edit-issue`; these write the read-only fields only their app may |
| Custom JQL functions' precomputations | `getPrecomputations`, `updatePrecomputations`, `getPrecomputationsByID` | No: an app's cache for its own JQL function |
| UI modifications | `getUiModifications`, `createUiModification`, `updateUiModification`, `deleteUiModification` | No: a Forge app's changes to Jira's screens |
| Workflow transition rules of an app | `getWorkflowTransitionRuleConfigurations`, `updateWorkflowTransitionRuleConfigurations` | No: a person edits workflows through `jira::api::update-workflows` |
| Connect app properties | `AddonPropertiesResource` get, put, delete, list | No: an app's own storage |
| Dynamic modules | `DynamicModulesResource` get, register, remove | No: an app registering its own pieces |
| App migration | `AppIssueFieldValueUpdateResource.updateIssueFields_put`, `MigrationResource.updateEntityPropertiesValue_put`, `MigrationResource.workflowRuleSearch_post`, `ConnectToForgeMigrationFetchTaskResource.fetchMigrationTask_get`, `ConnectToForgeMigrationTaskSubmissionResource.submitTask_post` | No: an app moving its data from server or to Forge |
| Service registry | `ServiceRegistryResource.services_get` | No: an app's own services |
| Forge app properties | `getForgeAppPropertyKeys`, `getForgeAppProperty`, `putForgeAppProperty`, `deleteForgeAppProperty` | No: a Forge app's own storage |

Where an operator does want one, the route is an app credential through connect (a client-credentials account, in a suite that takes one beside the sign-in, or a Forge app of their own); none is offered here.

**7 Atlassian offers to basic authentication only,** one of them no longer. The route of the others is a call through an [API token account](#an-api-token-instead-of-a-sign-in), not built yet:

| Operation | Route |
| --- | --- |
| `setLocale` | None: marked as removed since 16 February 2026. `jira::preferences::set-language` says where the person sets it |
| `redact`, `getRedactionStatus` | `jira::issues::redact`, which names the route |
| `getUserEmail`, `getUserEmailBulk` | A token account. A person's email as Jira shows it, within their profile visibility, is in `jira::api::get-user` now |
| `deleteWorkflowTransitionRuleConfigurations` | A token account; it deletes an app's transition rules, as above |
| `getWorklogsByIssueIdAndWorklogId` | Internal; `jira::api::get-worklogs-for-ids` reads the same worklogs now |

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Atlassian account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Jira is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Atlassian or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Jira answered with an error, such as 404 for an unknown issue, 403 for a permission the person lacks, or 400 for a field it refuses | Its `status`; its `reason` says "no reason given" until connect reads Jira's `errorMessages` and `errors` |
| `UnexpectedAnswer` | Jira answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `SiteNotFound` | The site named is not one the account reaches, or it reaches several and none was named | Pass `site`, or set `default_site`; an API token is for one site |
| `ChoiceNotFound` | A transition or issue type named that the issue or project does not offer, or a status several transitions lead to | Its message lists the ones there are, transitions with their ids |
| `AnswerTooLarge` | An attachment is larger than connect passes on | Open it in Jira |
| `NeedsPersonApproval` | The person has not approved exactly this call; nothing was sent | Ask, and call again with the same input once they did |
| `CommentNotChanged`, `IssueNotChanged` | It could not be read before it was to change, or Jira answered 400 to a change of a comment only a role or group can see; `reason` says which. Nothing was written | Try again; after a 400 the person can change the comment in Jira |
| `CommentNotAdded` | The issue is a customer's request. Nothing was added | Call `jira-service-management::comments::create`, as the message says |
| `WouldLoseFormatting` | The new text would have lost formatting of a description or comment that says something; `lost` names it. Nothing was changed | Send the document that is there with only its words changed; or say in `names.dropped` what the person agrees to lose |
| `PartsNotKept` | The new text has other pictures or other parts no line can show than what stands there now, in another order, or none because it is plain. Nothing was changed | Read the document again, change only the words around them and send it whole |
| `ChangeRefused` | A click in the console was not even tried: `forbidden`, the call is not a page's own; `unsupported`, `console_changes` is off; `needs_approval`, with `small` a click alone is not enough for it; `unavailable`, it could not be written down; `invalid`, this change does not take that input; `changed`, Jira no longer offers that move. Nothing was changed | Its message says which |
| `ChangedSince` | Somebody changed the issue after the `unchanged_since` given. Nothing was changed | Read it again |
| `NothingChanged` | A function that runs without asking could not read what it would replace: a preference, or the person's own columns. Nothing was sent | Try again |
| `NotWhatWasApproved` | Something the call names is called otherwise now, or Jira did not say; `what` says which (`names.issue`), `reason` whether it `reads_otherwise` or is `unreadable`; `before` is what the change replaces, and `rest_unreadable` what it leaves out and cannot send back; `instead` what does it where Jira does not say. Nothing was changed | Read it again and ask anew; for `rest_unreadable`, make the change in Jira itself |
| `invalid_input` | The call does not fit: a field the function does not take, a name it lacks, nothing to change, or a line too long for the person to read. Nothing was sent | Its message names the field; correct the call |
| `AsksFirst` | A filter or dashboard is not the person's alone, or Jira does not say so; `reason` says which, `what` and `id` about which filter or dashboard. Nothing was changed | Call the function `function_id` names, which asks the person |
| `MadeNotPrivate` | The filter or dashboard was made, and Jira says that others can see or edit it | Do not make it again; tell the person to look at its sharing |
| `NotOffered` | Atlassian's OAuth API does not offer this yet, a person's sign-in does not hold its scope, or the function always refuses; it names why and the route, and nothing was sent | Tell the person; see [What asks](#what-asks-what-runs-what-refuses), [Not offered yet](#not-offered-yet-their-routes) and [Scopes](#scopes) |

A generated function's input is checked against Atlassian's documented parameters before anything is sent; one that does not match fails the call without reaching Jira.

## Permissions

`iii-permissions.yaml` denies agents the worker's own `on-config-change` hook, the event's poll, the watch's look, `jira::on-account-removed`, which deletes what is kept about a removed account, and the 165 functions that decide who may do what, then lists the 19 writes that run and every read: the hand-written ones, the reads among the route functions, and the 352 generated reads. A write it does not list asks the person or refuses. `scripts/permissions.ts` writes the file from the served functions (`pnpm --filter jira permissions`), and `scripts/deny.ts` writes the same 165 into agent-guard's default deny list (`pnpm --filter jira deny`); a test fails when either is behind.

On an engine whose approval gate gives no receipt of the person's answer, every function that asks refuses.

## Needs from Connect

- **Jira's OAuth credentials for on-premises tools** beside the sign-in: a suite has one kind of sign-in, so client credentials would need a service of their own, as the API token has. That would unblock the 44 refused provider functions.

## Prove it without an Atlassian account

`tests/stand-in.ts` is Atlassian on this machine: a consent page that agrees at once, a token endpoint whose refresh tokens rotate, `/me`, the site list and the fake Jira. `ATLASSIAN_STAND_IN` points the suite's description at it, for connect and this worker alike; it is for proofs only, and an account connected to it never reaches Atlassian.

```sh
node workers/jira/tests/stand-in.ts 4610
ATLASSIAN_STAND_IN=http://127.0.0.1:4610 pnpm --filter connect dev
ATLASSIAN_STAND_IN=http://127.0.0.1:4610 pnpm --filter jira dev
# On the scratch engine console's Connections page, Atlassian's Set up the app: client ID
# stand-in, any secret (connect::clients::set answers that page alone).
pnpm call connect::pages::start '{"headers":{},"query_params":{"service":"jira","account":"proof"}}'
# open the location it answers; the stand-in sends it back to connect's callback
pnpm call jira::issues::search '{"account":"proof","jql":"project = PROJ"}'
pnpm call jira::api::get-issue-watchers '{"account":"proof","issueIdOrKey":"PROJ-1"}'
```
