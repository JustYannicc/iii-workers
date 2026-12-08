# jira

Jira Cloud as functions on the engine, for any Atlassian account connected through [`signalbox-connect`](../connect): what a person does in Jira's web app, an agent can do and see the same. Every operation Atlassian documents for Jira and Jira Software is a typed function generated from Atlassian's own OpenAPI documents (700 of them); hand-written functions sit beside them where the raw API is hard for a person or an agent to use (text instead of Atlassian Document Format, names instead of ids); and what Atlassian's OAuth API does not offer has a function too, which fails with `NotOffered` naming the route that will carry it.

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
4. Put the app's secret in the token store with `signalbox-connect` as its reader, then `pnpm call connect::clients::set '{"service":"atlassian","client_id":"…","client_secret":"secret://ATLASSIAN_CLIENT_SECRET"}'`.

Then a person opens `<public_url>/connect`, ticks Jira under **Atlassian**, presses **Connect Atlassian** and agrees at Atlassian. An account that already has Confluence shows **Turn on Jira** instead. An account connected before this version asked for fewer scopes: Jira shows as needing to be turned on again, and the link does it.

```sh
pnpm call connect::accounts::sign-in '{"service":"jira","account":"work"}'   # the link to open
```

A site whose administrator blocks user-installed apps shows "App is blocked by an admin" at consent; the administrator allows user apps or this app under **Admin → Apps → Connected apps**.

### Scopes

What a person consents to, `src/service.ts`. Classic scopes wherever Atlassian accepts them; Jira Software's boards, sprints and epics accept granular scopes only. 23 in all, with `read:me` and `offline_access`.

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

Not asked for: the DevOps scopes (`*:dev-info:jira`, `*:build-info:jira`, `*:deployment-info:jira`, `*:feature-flag-info:jira`, `*:remote-link-info:jira`, `*:security:jira`). Atlassian grants them to a provider app (a Connect or Forge app, or Jira's own OAuth credentials for on-premises tools), not to a person; the `jira::agile::*` functions for builds, deployments and the like need such a credential ([Needs from Connect](#needs-from-connect)).

### An API token instead of a sign-in

Every function works the same with an account that is a scoped Atlassian API token rather than a sign-in: the addresses are the same, only the credential differs. Such an account cannot list its sites, so its calls name the site (`site: "example"`) or the `default_site` setting does, and the worker reads the site's cloud id from its public `https://<site>.atlassian.net/_edge/tenant_info`, with no credential. A token also reaches what Atlassian refuses OAuth apps: Jira's automation rules, setting the language and redaction. Linking one needs connect to send it as Atlassian's `Basic` email-and-token header, which pull request 20 adds.

## Functions

Every function takes `account`, the name of a connected Atlassian account (the default without it), and `site` (above). Functions that change nothing are marked `readOnly`.

### Hand-written

Descriptions, comments and worklog comments are written as plain text (blank lines part paragraphs; `[~accountid:<account id>]` mentions a person, as in Jira's own markup) and read back as text; Jira's rich formatting is not kept. Custom fields go through `fields`, by id, in Jira's own shape; `jira::create-fields::list` says which exist.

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

### Generated: every documented operation

`jira::api::<operation>` for each of the 595 operations of the [Jira platform REST API v3](https://developer.atlassian.com/cloud/jira/platform/rest/v3/) (291 reads), and `jira::agile::<operation>` for each of the 105 of [Jira Software](https://developer.atlassian.com/cloud/jira/software/rest/) (53 reads): 61 for boards, backlogs, sprints and epics, 44 for the DevOps provider APIs. `<operation>` is Atlassian's operationId in kebab case: `getIssue` is `jira::api::get-issue`, `getAllSprints` is `jira::agile::get-all-sprints`. The input is the operation's documented path and query parameters by their documented names, `body` for a JSON body, `files: [{ base64, content_type, name }]` for an upload; the answer is Jira's JSON as it comes. Reads, and the POSTs that only search, are `readOnly`.

Find one with `engine::functions::list` and filter by prefix, or read Atlassian's reference for the operation's name:

```sh
pnpm call engine::functions::list '{}' | grep 'jira::api::.*worklog'
pnpm call jira::api::link-issues '{"body":{"type":{"name":"Blocks"},"inwardIssue":{"key":"PROJ-1"},"outwardIssue":{"key":"PROJ-2"}}}'
pnpm call jira::agile::move-issues-to-sprint-and-rank '{"sprintId":7,"body":{"issues":["PROJ-1"]}}'
```

Atlassian documents two query parameters of Jira Software as objects: `state` of `jira::agile::get-all-sprints` and `type` of `jira::agile::get-all-boards`. Their generated inputs take only an object, so filter sprints by state with `jira::agile::get-issues-for-sprint` or read them all ([Needs from atlassian](#needs-from-atlassian)).

### Not offered yet: their routes

What a person can do in Jira and Atlassian's OAuth API cannot is a function all the same, under the name it keeps once a route is built. Today each fails with `NotOffered` (`capability`, `reason`, `route`) and sends nothing to Jira.

| Function | Writes | Route |
| --- | --- | --- |
| `jira::attachments::download` |  | connect's `service.download` (pull request 20): `GET /rest/api/3/attachment/content/<id>?redirect=false` |
| `jira::issues::export` |  | iii's browser worker on the issue search: Export (CSV, Word, XML, printable) |
| `jira::issues::redact` | yes | An API token account: `POST /rest/api/3/redact`, Atlassian's for basic authentication only |
| `jira::reports::get` |  | Browser worker: the board's Reports. The API lists a board's reports, not their figures |
| `jira::boards::set-columns` | yes | Browser worker: Board settings > Columns. The API reads a board's configuration only |
| `jira::filters::subscribe` | yes | Browser worker: the filter's Subscribe |
| `jira::notifications::list` |  | Browser worker: the bell. Atlassian's notification inbox has no public API |
| `jira::preferences::set-language` | yes | An API token account: `PUT /rest/api/3/mypreferences/locale`, basic authentication only |
| `jira::automation::rules::list`, `jira::automation::rules::run`, `jira::automation::rules::set-enabled` | run and set-enabled | An API token account on Atlassian's [Automation REST API](https://developer.atlassian.com/cloud/automation/rest/), which refuses OAuth 2.0 and Forge apps |

A browser route needs the account signed in to Atlassian in the browser worker's profile, once, by a person; nothing here signs in.

## Jira Cloud, measured

What a person does in Jira Cloud's web app, feature by feature, and how this worker does it: **through the API** (the functions named), **through another route** (the route named, with a function where a person would ask for it), or **not possible** (why). 80 features: 61 through the API, 18 through another route, 1 not possible.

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
| Attach a file |  | `jira::api::add-attachment`, whose bytes reach Jira once connect's `service.send` carries `bytes` (pull request 20); the upload header is set already |  |
| Download or preview an attachment |  | `jira::attachments::download` through connect's `service.download` (pull request 20) |  |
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
| Details: name, key, lead, category, default assignee, avatar | `jira::api::update-project` (an avatar's image once connect carries bytes; [Needs from atlassian](#needs-from-atlassian)) |  |  |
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

Where an operator does want one, the route is an app credential through connect (client credentials, pull request 20, or a Forge app of their own); none is offered here.

**7 Atlassian offers to basic authentication only.** The route is an API token account through connect (`in: "basic"`, pull request 20):

| Operation | Route |
| --- | --- |
| `setLocale` | `jira::preferences::set-language`, which names the route |
| `redact`, `getRedactionStatus` | `jira::issues::redact`, which names the route |
| `getUserEmail`, `getUserEmailBulk` | A token account. A person's email as Jira shows it, within their profile visibility, is in `jira::api::get-user` now |
| `deleteWorkflowTransitionRuleConfigurations` | A token account; it deletes an app's transition rules, as above |
| `getWorklogsByIssueIdAndWorklogId` | Internal; `jira::api::get-worklogs-for-ids` reads the same worklogs now |

## Settings

| Setting | Default | What it changes |
| --- | --- | --- |
| `default_site` | empty | The site a call uses when it names none and the account reaches several, or always for an API token account (by name or address, not cloud id) |
| `page_size` | `25` | How many a hand-written list answers when the call does not say (1 to 100) |

`pnpm call configuration::set '{"id":"jira","value":{"default_site":"example","page_size":25}}'`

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
| `NotOffered` | Atlassian's OAuth API does not offer this yet; it names why and the planned route | Tell the person; see [Not offered yet](#not-offered-yet-their-routes) |

A generated function's input is checked against Atlassian's documented parameters before anything is sent; one that does not match fails the call without reaching Jira.

## Permissions

`iii-permissions.yaml` denies the worker's own `on-config-change` hook to agents first, then lists every read: the hand-written ones, the reads among the route functions, and the 344 generated reads. Everything else writes in the person's name, where colleagues see it, and needs approval; some of it, such as `jira::api::delete-project-asynchronously` or a bulk delete, cannot be undone. `scripts/permissions.ts` writes the file from the served functions (`pnpm --filter jira permissions`), and a test fails when the two disagree.

## Needs from Connect

Pull request 20 of connect brings what the rest needs:

- **`bytes` in `service.send`**: uploads. `jira::api::add-attachment` builds the multipart body today, and connect on main drops it; the `X-Atlassian-Token: no-check` Atlassian asks of uploads is already in this service's `api.headers`.
- **`service.download`**: an answer that is a file. `jira::attachments::download` becomes: the name and type from `GET <api>/attachment/<id>`, the bytes from `service.download({ account, method: "GET", path: "<api>/attachment/content/<id>", query: { redirect: "false" } })`, and `siteOf` gains a `download` bound to the account as `send` is. Thumbnails and avatars the same way.
- **`auth.type: "api_key"` with `in: "basic"`**: an API token account of the Atlassian suite, for automation rules, the language and redaction.
- **Client credentials**: Jira's own OAuth credentials for on-premises tools, for the `jira::agile::*` DevOps functions (builds, deployments, development information, feature flags, remote links, security, operations, DevOps components).

### Needs from atlassian

- Atlassian documents `state` of `getAllSprints` and `type` of `getAllBoards` as `"type": "object"`; they are comma-separated strings. The generator should loosen such a query parameter to a string or a list of strings, as it loosens other loose shapes.
- `createProjectAvatar`, `createIssueTypeAvatar` and `storeAvatar` take the image as the body (`*/*`), which the generator records as no body. They need a `bytes` body like an upload's.

## Prove it without an Atlassian account

`tests/stand-in.ts` is Atlassian on this machine: a consent page that agrees at once, a token endpoint whose refresh tokens rotate, `/me`, the site list and the fake Jira. `ATLASSIAN_STAND_IN` points the suite's description at it, for connect and this worker alike; it is for proofs only, and an account connected to it never reaches Atlassian.

```sh
node workers/jira/tests/stand-in.ts 4610
ATLASSIAN_STAND_IN=http://127.0.0.1:4610 pnpm --filter signalbox-connect dev
ATLASSIAN_STAND_IN=http://127.0.0.1:4610 pnpm --filter jira dev
pnpm call connect::clients::set '{"service":"atlassian","client_id":"stand-in","client_secret":"secret://STAND_IN_SECRET"}'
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
| `src/rich-text.ts` | Plain text to Atlassian Document Format, with mentions |
| `src/api.ts` | The generated functions of both documents, on the site lookup |
| `src/routes.ts` | The handlers that refuse with `NotOffered` and a route |
| `src/functions.ts`, `src/index.ts` | Everything served, and the worker |
| `scripts/permissions.ts` | Writes `iii-permissions.yaml` from the served functions |
| `tests/fake-jira.ts`, `tests/fake-jira-more.ts` | A stand-in for Jira's REST APIs, from Atlassian's published shapes |
| `tests/worker.ts` | The functions on a test worker with connect standing in |
| `tests/*.test.ts` | The handlers, the generated functions, the routes and the permissions file |
| `tests/stand-in.ts` | The fake Jira and an OAuth server over HTTP, for a proof on an engine |
