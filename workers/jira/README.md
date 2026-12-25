# jira

Jira Cloud as functions on the engine, for any Atlassian account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect): what a person does in Jira's web app, an agent can do and see the same. Every operation Atlassian documents for Jira and Jira Software is a typed function generated from Atlassian's own OpenAPI documents (700 of them, 656 callable with a person's sign-in); hand-written functions sit beside them where the raw API is hard for a person or an agent to use (text instead of Atlassian Document Format, names instead of ids); and what Atlassian's OAuth API does not offer has a function too, which fails with `NotOffered` naming the route that will carry it.

## Install

```sh
iii call compose::add worker=connect worker=jira
```

It needs [connect](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect) on the same engine, which holds the Atlassian accounts and adds their credentials to each request.

## Quickstart

```sh
iii call jira::issues::search --json '{"jql":"assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC"}'
# { "issues": [ { "key": "PROJ-12", "summary": "…", "status": "In Progress", "url": "https://<site>.atlassian.net/browse/PROJ-12", … } ], "next_page_token": null }

iii call jira::issues::transition --json '{"key":"PROJ-12","to":"Done","comment":"Shipped."}'
# { "key": "PROJ-12", "transition": { "id": "31", "name": "Done", "to": "Done" } }

iii call jira::api::get-issue --json '{"issueIdOrKey":"PROJ-12","fields":["summary","status"]}'
# Jira's own answer for the issue, as its REST API documents it
```

## Configuration

Entry `default-jira` in the default Compose namespace (`jira` when started directly); a change applies to the next call, without a restart. An account is connected through connect (see Connect an account, below).

| Setting | Default | What it changes |
| --- | --- | --- |
| `default_site` | empty | The site a call uses when it names none and the account reaches several, or always for an API token account (by name or address, not cloud id) |
| `page_size` | `25` | How many a hand-written list answers when the call does not say (1 to 100) |
| `poll_seconds` | `60` | Seconds between two looks at an account while something observes its [event](#events) (30 to 3600) |
| `event_accounts` | empty | The accounts that are looked at, by their names on the Connections page; empty for every connected Jira account |
| `due_limit` | `1000` | Changes that may wait to go out before a look is held |
| `event_attempts` | `5` | Tries at a change whose delivery may have landed, before it is passed over |

`pnpm call configuration::set '{"id":"default-jira","value":{"default_site":"example","page_size":25}}'`

## How it works

Jira is a service of the Atlassian suite. One Atlassian sign-in serves Jira, Confluence and Jira Service Management, each turned on by itself; turning one on later asks Atlassian only for what it adds. The worker holds no token. It sends every request through `connect::request`, which adds the account's token and renews it.

## Sites

One Atlassian account can reach several sites (`example.atlassian.net`). Every Jira address is `https://api.atlassian.com/ex/jira/<cloud id>/…`, so the site is part of each call, not of the account: every function takes `site`, a site's name, address or cloud id, and without it uses

1. the `default_site` setting, when the account reaches that site;
2. else the account's only site;
3. else fails with `SiteNotFound`, which lists the sites to choose from.

`jira::sites::list` answers the sites an account reaches.

## Connect an account

Atlassian lets no app register itself for its REST APIs, so whoever runs the engine registers one OAuth 2.0 (3LO) app once at [developer.atlassian.com](https://developer.atlassian.com/console/myapps/):

1. **Create → OAuth 2.0 integration.** Under **Permissions** add the **User identity API** (scope `read:me`) and the **Jira API** with the scopes [below](#scopes). Add the scopes of Confluence and Service Management too when those workers are used; each product's sign-in asks only for its own.
2. **Authorization → Callback URL**: the address `connect::clients::list` shows, `<public_url>/connect/callback`. Atlassian takes HTTPS only.
3. **Distribution**: turn sharing on, or only the app's owner can sign in.
4. Give connect the app on the Connections page in iii's console: **Set up the app**, the client ID and its secret, pasted; the console keeps the secret in the secret store with connect as its only reader (`connect::clients::set` is the page's alone).

Open **Connections** in iii's console. For a new account, choose **Connect Atlassian** and sign in. The list that opens has the services to ask for ticked. If Jira is off for an account, choose **Choose services** in the account's menu, tick it and approve access at Atlassian. Older accounts may need to grant the additional permissions here too.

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

Their route is a provider credential through connect ([Needs from Connect](#needs-from-connect)). Every other generated function, 656, is callable with the scopes above.

### An API token instead of a sign-in

The worker is written for an account that is a scoped Atlassian API token as well as a sign-in: the addresses are the same, only the credential differs. Such an account cannot list its sites, so its calls name the site (`site: "example"`) or the `default_site` setting does, and the worker reads the site's cloud id from its public `https://<site>.atlassian.net/_edge/tenant_info`, with no credential. A token also reaches what Atlassian refuses OAuth apps: Jira's automation rules, setting the language and redaction. Connect sends such a token as Atlassian's `Basic` email-and-token header (`auth.type: "api_key"`, `in: "basic"`), but a suite has one sign-in kind and the Atlassian suite's is OAuth, so no account of it can be a token yet ([Needs from Connect](#needs-from-connect)).

## Functions

Every function takes `account`, the name of a connected Atlassian account (the default without it), and `site` (above). Functions that change nothing are marked `readOnly`.

### Hand-written

Descriptions, comments and worklog comments are written as plain text (blank lines part paragraphs; `[~accountid:<account id>]` mentions a person, as in Jira's own markup) and read back as text; Jira's rich formatting is not kept. Custom fields go through `fields`, by id, in Jira's own shape; `jira::create-fields::list` says which exist.

`jira::comments::update` changes a comment's text and leaves who sees it as it is: it reads the comment first, one small request more, and sends its restriction back with the text, as well as the mark of an internal note in Jira Service Management. A comment only a role or group can see carries `visible_to` in the answers (`role Administrators`, `group jira-users`), and changing it takes that same `visible_to`, so the person who approves the call reads who sees the comment. Without it, with another one, or when the comment can't be read, nothing is written. A reply takes who sees it from the comment it answers, and Jira refuses to change that; if it refuses the restriction sent back unchanged too, the text is not changed either.

| Function | Does | Writes |
| --- | --- | --- |
| `jira::sites::list` | The Jira sites the account reaches |  |
| `jira::issues::search` | Issues by JQL, a page at a time |  |
| `jira::issues::get` | One issue, its description as text |  |
| `jira::issues::create` | Create an issue | yes |
| `jira::issues::update` | Change an issue's fields | yes |
| `jira::issues::delete` | Delete an issue for good | yes |
| `jira::transitions::list` | The transitions an issue can take now |  |
| `jira::issues::transition` | Move an issue, by transition or target status, with a comment | yes |
| `jira::comments::list` | Comments, newest first, as text |  |
| `jira::comments::create`, `jira::comments::update`, `jira::comments::delete` | Add, change, remove a comment | yes |
| `jira::worklogs::list` | Work logged on an issue, its comments as text |  |
| `jira::worklogs::add` | Log time (`1h 30m`) with a plain-text comment | yes |
| `jira::projects::list` | Projects the account can see |  |
| `jira::issue-types::list` | The issue types a project can create |  |
| `jira::create-fields::list` | The fields of a type when creating: required, kind, allowed values |  |
| `jira::users::search` | People by name or email, for an account id to assign or mention |  |
| `jira::attachments::download` | An attachment's file as base64, with its name, type and size |  |

### Generated: every documented operation

`jira::api::<operation>` for each of the 595 operations of the [Jira platform REST API v3](https://developer.atlassian.com/cloud/jira/platform/rest/v3/) (297 reads), and `jira::agile::<operation>` for each of the 105 of [Jira Software](https://developer.atlassian.com/cloud/jira/software/rest/) (53 reads): 61 for boards, backlogs, sprints and epics, 44 for the DevOps provider APIs. `<operation>` is Atlassian's operationId in kebab case: `getIssue` is `jira::api::get-issue`, `getAllSprints` is `jira::agile::get-all-sprints`. The input is the operation's documented path and query parameters by their documented names, `body` for a JSON body, `files: [{ base64, content_type, name }]` for an upload; `file: { base64, content_type }` for an operation that takes an image's bytes (an avatar). The answer is Jira's JSON in its documented shape, read leniently: nothing is required and any value may be null, so an answer that drifts from Atlassian's documents still passes whole. A query parameter Atlassian documents as an object takes text, and a list Atlassian takes as the name repeated is sent that way. A path value that is empty, `.` or `..` is refused unsent. Reads, and the POSTs that only search, are `readOnly`.

Find one with `engine::functions::list` and filter by prefix, or read Atlassian's reference for the operation's name:

```sh
pnpm call engine::functions::list '{}' | grep 'jira::api::.*worklog'
pnpm call jira::api::link-issues '{"body":{"type":{"name":"Blocks"},"inwardIssue":{"key":"PROJ-1"},"outwardIssue":{"key":"PROJ-2"}}}'
pnpm call jira::agile::move-issues-to-sprint-and-rank '{"sprintId":7,"body":{"issues":["PROJ-1"]}}'
```

An attachment's bytes come from `jira::attachments::download`, with its name and size; the generated `jira::api::get-attachment-content`, its thumbnail and the avatar images answer the file's bytes through connect's download too.

### Not offered yet: their routes

What a person can do in Jira and Atlassian's OAuth API cannot is a function all the same, under the name it keeps once a route is built. Today each fails with `NotOffered` (`capability`, `reason`, `route`) and sends nothing to Jira.

| Function | Writes | Route |
| --- | --- | --- |
| `jira::issues::export` |  | iii's browser worker on the issue search: Export (CSV, Word, XML, printable) |
| `jira::issues::redact` | yes | An API token account (below): `POST /rest/api/3/redact`, Atlassian's for basic authentication only |
| `jira::reports::get` |  | Browser worker: the board's Reports. The API lists a board's reports, not their figures |
| `jira::boards::set-columns` | yes | Browser worker: Board settings > Columns. The API reads a board's configuration only |
| `jira::filters::subscribe` | yes | Browser worker: the filter's Subscribe |
| `jira::notifications::list` |  | Browser worker: the bell. Atlassian's notification inbox has no public API |
| `jira::preferences::set-language` | yes | An API token account: `PUT /rest/api/3/mypreferences/locale`, basic authentication only |
| `jira::automation::rules::list`, `jira::automation::rules::run`, `jira::automation::rules::set-enabled` | run and set-enabled | An API token account on Atlassian's [Automation REST API](https://developer.atlassian.com/cloud/automation/rest/), which refuses OAuth 2.0 and Forge apps |

An API token route needs connect to hold a token account in the Atlassian suite beside the sign-ins ([Needs from Connect](#needs-from-connect)). A browser route needs the account signed in to Atlassian in the browser worker's profile, once, by a person; nothing here signs in.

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
- **An account is a person at Atlassian.** When its name is given to another, the event starts from now there (`account_changed`). Renamed, it starts from now under its new name. One that needs a person to sign in is left out until they did, then goes on from where it stood. An API token account is looked at on the `default_site` alone.
- **Gone with the account.** The places and what is due behind them are deleted from `state` when the person removes the account on Connections, through [`removed-accounts`](https://github.com/JustYannicc/iii-workers/tree/main/packages/removed-accounts). They hold ids and times.
- **Bounded.** A change the engine refused stays due until it goes out; one that may have been sent is tried `event_attempts` times, then passed over with `gave_up`. While `due_limit` changes wait, the look is held and says `due_full`. An issue that cannot be read is named under `unreadable` and passed over. An account on so many sites, or with so much changed on them, that one look does not do for all has the rest looked at next time (`sites_left`).

`live/events.ts` proves it on a scratch engine against Jira sites in memory: changes in two accounts and at three sites, and around a restart of the worker, each once, with no word of theirs in an event, the engine's logs or what is kept. How Jira behaves is from Atlassian's documentation and, for the times of a bulk changelog (milliseconds, where the documentation has a date), from what other projects report; no connected account was used.

## Jira Cloud, measured

What a person does in Jira Cloud's web app, feature by feature, and how this worker does it: **through the API** (the functions named), **through another route** (the route named, with a function where a person would ask for it), or **not possible** (why). 73 features: 56 through the API, 16 through another route, 1 not possible.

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
| Watch, unwatch, see watchers | `jira::api::add-watcher`, `jira::api::remove-watcher`, `jira::api::get-issue-watchers` |  |  |
| Vote | `jira::api::add-vote`, `jira::api::remove-vote`, `jira::api::get-votes` |  |  |
| Log work, edit or delete a worklog | `jira::worklogs::add`, `jira::worklogs::list`, `jira::api::update-worklog`, `jira::api::delete-worklog` |  |  |
| History | `jira::api::get-change-logs` |  |  |
| Clone | `jira::api::get-issue`, then `jira::api::create-issue` with its fields, then `jira::api::link-issues` with type Cloners |  |  |
| Move to another project or type | `jira::api::submit-bulk-move`, `jira::api::get-bulk-operation-progress` |  |  |
| Archive, restore (Premium) | `jira::api::archive-issues`, `jira::api::unarchive-issues` |  |  |
| Delete | `jira::issues::delete`, `jira::api::delete-issue` |  |  |
| Share by email | `jira::api::notify` |  |  |
| Bulk change: edit, transition, watch, delete | `jira::api::submit-bulk-edit`, `jira::api::submit-bulk-transition`, `jira::api::submit-bulk-watch`, `jira::api::submit-bulk-delete` |  |  |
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
| Save, edit, delete a filter; my and starred filters | `jira::api::create-filter`, `jira::api::update-filter`, `jira::api::delete-filter`, `jira::api::get-my-filters`, `jira::api::get-favourite-filters`, `jira::api::get-filters-paginated` |  |  |
| Star a filter | `jira::api::set-favourite-for-filter` |  |  |
| Share a filter, default sharing | `jira::api::add-share-permission`, `jira::api::delete-share-permission`, `jira::api::set-default-share-scope` |  |  |
| Change a filter's owner | `jira::api::change-filter-owner` |  |  |
| A filter's columns | `jira::api::set-columns` |  |  |
| Subscribe to a filter |  | `jira::filters::subscribe`, browser worker |  |
| Export results: CSV, Word, XML, print |  | `jira::issues::export`, browser worker |  |

### Boards, backlogs and sprints

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| Find a board, see its issues | `jira::agile::get-all-boards`, `jira::agile::get-issues-for-board` |  |  |
| Create or delete a board | `jira::agile::create-board`, `jira::agile::delete-board` |  |  |
| Board features: sprints, backlog, estimation | `jira::agile::get-features-for-board`, `jira::agile::toggle-features` |  |  |
| Read a board's settings and quick filters | `jira::agile::get-configuration`, `jira::agile::get-all-quick-filters` |  |  |
| Change columns, swimlanes, card layout, quick filters, working days |  | `jira::boards::set-columns`, browser worker (Board settings) |  |
| Backlog | `jira::agile::get-issues-for-backlog`, `jira::agile::move-issues-to-backlog` |  |  |
| Rank | `jira::agile::rank-issues` |  |  |
| Create, edit, start, complete, delete a sprint; move issues into one | `jira::agile::create-sprint`, `jira::agile::partially-update-sprint` (`state`), `jira::agile::delete-sprint`, `jira::agile::move-issues-to-sprint-and-rank`, `jira::agile::get-issues-for-sprint` |  |  |
| Epics: their issues, move issues to one | `jira::agile::get-epics`, `jira::agile::get-issues-for-epic`, `jira::agile::move-issues-to-epic` |  |  |
| Estimate on a board | `jira::agile::estimate-issue-for-board` |  |  |
| Timeline: dates and dependencies | `jira::api::edit-issue` (start and due dates), `jira::api::link-issues` |  |  |
| Plans (Premium) | `jira::api::get-plans`, `jira::api::create-plan`, `jira::api::update-plan` |  |  |
| Reports: sprint, burndown, burnup, velocity, cumulative flow, control chart |  | `jira::reports::get`, browser worker; `jira::agile::get-reports-for-board` lists them |  |

### Dashboards and gadgets

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| Find and view dashboards | `jira::api::get-dashboards-paginated`, `jira::api::get-dashboard`, `jira::api::get-all-gadgets` |  |  |
| Create, edit, share, copy, delete a dashboard | `jira::api::create-dashboard`, `jira::api::update-dashboard`, `jira::api::copy-dashboard`, `jira::api::delete-dashboard` |  |  |
| Add, configure, move, remove a gadget | `jira::api::add-gadget`, `jira::api::update-gadget`, `jira::api::set-dashboard-item-property`, `jira::api::remove-gadget` |  |  |
| What a gadget draws |  | Browser worker on the dashboard; most gadgets draw a filter, which `jira::issues::search` reads now |  |

### Projects

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| Find projects | `jira::projects::list`, `jira::api::search-projects` |  |  |
| Create a project | `jira::api::create-project` |  |  |
| Details: name, key, lead, category, default assignee, avatar | `jira::api::update-project`, `jira::api::create-project-avatar` (`file`) |  |  |
| People and roles | `jira::api::get-project-roles`, `jira::api::add-actor-users`, `jira::api::set-actors` |  |  |
| Schemes: permissions, notifications, issue security | `jira::api::assign-permission-scheme`, `jira::api::get-notification-scheme-for-project` and the scheme functions |  |  |
| Issue types, fields, screens, workflows | `jira::api::get-fields`, `jira::api::create-custom-field`, `jira::api::create-workflows`, `jira::api::update-workflows` and the rest of `jira::api::*` |  |  |
| Components | `jira::api::create-component`, `jira::api::update-component`, `jira::api::delete-component`, `jira::api::get-project-components-paginated` |  |  |
| Versions and releases: release, archive, merge, reorder, release notes' issues | `jira::api::create-version`, `jira::api::update-version` (`released`, `archived`), `jira::api::merge-versions`, `jira::api::move-version`, `jira::api::get-version-related-issues` |  |  |
| Project features (team-managed) | `jira::api::toggle-feature-for-project` |  |  |
| Archive, restore, delete a project | `jira::api::archive-project`, `jira::api::restore`, `jira::api::delete-project-asynchronously` |  |  |

### Notifications and personal settings

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| Who am I, what may I do | `jira::api::get-current-user`, `jira::api::get-my-permissions` |  |  |
| Preferences: keyboard shortcuts, autowatch, default sharing | `jira::api::get-preference`, `jira::api::set-preference` |  |  |
| Language |  | `jira::preferences::set-language`, an API token account; `jira::api::get-locale` reads it now |  |
| The notification inbox |  | `jira::notifications::list`, browser worker |  |
| Email notification settings |  | Browser worker: Personal settings > Notifications; the older keys go through `jira::api::set-preference` |  |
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

**7 Atlassian offers to basic authentication only.** The route is an API token account through connect (`in: "basic"`), in a suite that takes one beside the sign-in:

| Operation | Route |
| --- | --- |
| `setLocale` | `jira::preferences::set-language`, which names the route |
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
| `SiteNotFound` | The site named is not one the account reaches, or it reaches several and none was named | Pass `site`, or set `default_site` |
| `ChoiceNotFound` | A transition or issue type named that the issue or project does not offer | Its message lists the ones there are |
| `CommentNotChanged` | A comment only a role or group can see was to be changed without naming them, the call named somebody who is not who sees it, or the comment could not be read. Nothing was written | Pass the `visible_to` the failure carries, or leave it out for a comment that is not restricted |
| `AnswerTooLarge` | An attachment is larger than connect passes on | Open it in Jira |
| `NotOffered` | Atlassian's OAuth API does not offer this yet, or the operation needs a scope a person's sign-in does not hold; it names why and the route, and nothing was sent | Tell the person; see [Not offered yet](#not-offered-yet-their-routes) and [Scopes](#scopes) |

A generated function's input is checked against Atlassian's documented parameters before anything is sent; one that does not match fails the call without reaching Jira.

## Permissions

`iii-permissions.yaml` denies agents the worker's own `on-config-change` hook, the event with its poll, and `jira::on-account-removed`, which deletes what is kept about a removed account. Then it lists every read: the hand-written ones, the reads among the route functions, and the 350 generated reads. Everything else writes in the person's name, where colleagues see it, and needs approval; some of it, such as `jira::api::delete-project-asynchronously` or a bulk delete, cannot be undone. `scripts/permissions.ts` writes the file from the served functions (`pnpm --filter jira permissions`), and a test fails when the two disagree.

## Needs from Connect

Connect's pull request 20 is in: uploads (`bytes` in `service.send`), downloads (`service.download`), Atlassian API tokens (`auth.type: "api_key"`, `in: "basic"`) and client credentials. Attaching and downloading files work through it now. What is still missing:

- **More than one sign-in kind in a suite.** Connect requires every service of a suite to sign in the same way (`auth` alike but for scopes) and an account to be of its service's one kind. The Atlassian suite signs in with OAuth, so an Atlassian API token cannot be an account of it, and neither can Jira's OAuth credentials for on-premises tools. What would close it: a service (or suite) that accepts several `auth` kinds, such as `oauth2` and `api_key` with `in: "basic"`, the kind kept on each account and used by `connect::request` for it, and `connect::accounts::list` saying which kind an account is (the atlassian package already reads a token account by its `secret`). That unblocks `jira::issues::redact`, `jira::preferences::set-language` and the three `jira::automation::rules::*` functions (Atlassian's Automation API refuses OAuth apps), and, with client credentials as a third kind, the 44 refused provider functions.
- A second registration of Jira as a token-only service in a suite of its own would work today, but it would split one person's Atlassian accounts in two and their sites with them; this worker does not do it.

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

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Jira in the Atlassian suite: its scopes and the upload header, through `atlassian` |
| `src/contracts.ts`, `src/contracts/` | The hand-written functions' contracts; what they share; worklogs; the routes not offered yet |
| `src/site.ts`, `src/settings.ts` | Which site a call goes to; the settings |
| `src/issues.ts`, `src/comments.ts`, `src/worklogs.ts`, `src/meta.ts` | The hand-written handlers |
| `src/comment-visibility.ts` | Who sees a comment, kept while its text changes |
| `src/events.ts`, `src/contracts/events.ts` | The event: whose a place is, which sites are asked, and what it says |
| `src/changed-issues.ts`, `src/jira-time.ts` | What changed at a site since the last look: the search, its paging, Jira's clock |
| `src/issue-kinds.ts` | What happened to an issue: created, moved, commented on |
| `src/rich-text.ts` | Plain text to Atlassian Document Format, with mentions |
| `src/api.ts` | The generated functions of both documents, on the site lookup |
| `src/routes.ts` | The handlers that refuse with `NotOffered` and a route |
| `src/functions.ts`, `src/index.ts` | Everything served, and the worker |
| `scripts/permissions.ts` | Writes `iii-permissions.yaml` from the served functions |
| `tests/fake-jira.ts`, `tests/fake-jira-more.ts` | A stand-in for Jira's REST APIs, from Atlassian's published shapes |
| `tests/fake-issues.ts`, `tests/events-world.ts`, `live/` | Jira sites in memory for the event, its test worker, and its proof on an engine |
| `tests/worker.ts` | The functions on a test worker with connect standing in |
| `tests/*.test.ts` | The handlers, the generated functions, the routes and the permissions file |
| `tests/stand-in.ts` | The fake Jira and an OAuth server over HTTP, for a proof on an engine |
