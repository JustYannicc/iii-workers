---
name: jira
description: >-
  Does in Jira Cloud what a person does in its web app, in their Atlassian account: issues, comments, worklogs, attachments, links, watchers, filters, boards, sprints, dashboards, projects and Jira's configuration. Use it when a person asks about their tickets, wants work in Jira created, changed or moved, or an automation needs the state of work in Jira.
---

# jira

This worker works with Jira Cloud as one Atlassian account that a person connected through `signalbox-connect`; the worker itself holds no token. A person can connect several accounts and name each, such as `work`. Every function takes that name as `account` and uses the default account without it. One account can reach several Jira sites, so every function also takes `site`: a site's name (`example`), address (`example.atlassian.net`) or cloud id, left out when the account reaches one site or the `default_site` setting names one.

It has three kinds of functions. Hand-written ones under their own names (`jira::issues::search`, `jira::worklogs::add`) read and write descriptions and comments as plain text and take names where Jira wants ids: start with these. Generated ones cover every operation Atlassian documents, `jira::api::<operation>` for the Jira platform REST API v3 and `jira::agile::<operation>` for Jira Software, named for Atlassian's operationId in kebab case (`getIssueWatchers` is `jira::api::get-issue-watchers`); they take the documented parameters by their documented names and answer Jira's JSON. A few functions name something Atlassian's OAuth API does not offer yet and fail with `NotOffered`, which says why and which route will carry it.

It needs `signalbox-connect` running on the same engine and an Atlassian account with Jira turned on.

## When to Use

- A person asks what they are working on: `jira::issues::search` with JQL such as `assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC`.
- A person names an issue (`PROJ-12`): `jira::issues::get`, then `jira::comments::list` and `jira::worklogs::list`.
- A person wants an issue created: `jira::projects::list`, `jira::issue-types::list` and `jira::create-fields::list`, then `jira::issues::create`.
- A person says an issue is done or started: `jira::issues::transition` with `to` set to the status, such as `Done`.
- A person wants someone assigned or mentioned: `jira::users::search` for the account id, then `assignee_id`, or `[~accountid:<id>]` in a comment's text.
- A person logs time: `jira::worklogs::add` with `time_spent` such as `1h 30m`.
- Anything else the web app does (link issues, watch, vote, filters and their sharing, sprints, backlog, ranking, epics, dashboards, versions, components, project settings): find the generated function with `engine::functions::list`, filtering ids by `jira::api::*` or `jira::agile::*` and a word of the task (`worklog`, `sprint`, `filter`, `version`), read its `request_format`, and call it with the parameters Atlassian documents; a JSON body goes in `body`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries. `SiteNotFound`: ask which site, or pass one from `jira::sites::list`.

## Boundaries

- Every function not marked `readOnly` acts in the person's name where colleagues see it. Confirm with the person first; deleting an issue, a project or a bulk delete cannot be undone.
- JQL must be bounded: Jira refuses a query without a restriction such as `project = X` or `assignee = currentUser()`.
- Hand-written text is plain both ways; Jira's formatting is not kept. For rich text, call the generated function with an Atlassian Document Format body.
- A generated function answers Jira's JSON as it comes, and refuses an input that does not match Atlassian's documented parameters before sending it.
- Uploading an attachment (`jira::api::add-attachment`) and downloading one (`jira::attachments::download`) need connect to carry bytes; until it does, the upload arrives without its file and the download fails with `NotOffered`.
- Atlassian refuses OAuth apps the automation rules, the language and redaction; those functions fail with `NotOffered` naming an API token account as the route. Exports, reports, board column changes, filter subscriptions and the notification inbox name iii's browser worker.
- The `jira::agile::*` functions for builds, deployments, development information, feature flags, remote links, security and operations need a provider app's credential, not a person's, and Jira refuses them for a signed-in person.
- Confluence pages and Service Management requests are other workers of the Atlassian suite.

## Functions

- `jira::sites::list` — the Jira sites the account reaches.
- `jira::issues::search` — issues matching JQL, with key, summary, status, type, priority, assignee and project.
- `jira::issues::get` — one issue with its description as text, labels, dates, parent and subtasks.
- `jira::issues::create` — a new issue or subtask in a project.
- `jira::issues::update` — change summary, description, assignee, priority, labels, due date or any field.
- `jira::issues::delete` — delete an issue for good.
- `jira::transitions::list`, `jira::issues::transition` — the moves an issue can take now, and making one.
- `jira::comments::list`, `jira::comments::create`, `jira::comments::update`, `jira::comments::delete` — an issue's comments as text.
- `jira::worklogs::list`, `jira::worklogs::add` — work logged on an issue, its comment as text.
- `jira::projects::list` — projects the account can see.
- `jira::issue-types::list`, `jira::create-fields::list` — what a project can create, and the fields each type needs.
- `jira::users::search` — people by name or email, for their account id.
- `jira::api::<operation>` — each of the 595 operations of Jira's platform REST API v3.
- `jira::agile::<operation>` — each of the 105 operations of Jira Software: boards, backlogs, sprints, epics and the DevOps provider APIs.
- `jira::attachments::download` — an attachment's file; not offered until connect downloads bytes.
- `jira::issues::export` — the issues of a JQL query as a CSV, Word, XML or printable file; not offered yet.
- `jira::issues::redact` — redact a passage of an issue for good; not offered yet.
- `jira::reports::get` — a board's sprint, burndown, velocity or flow report; not offered yet.
- `jira::boards::set-columns` — a board's columns and their statuses; not offered yet.
- `jira::filters::subscribe` — email a filter's issues on a schedule; not offered yet.
- `jira::notifications::list` — the person's notification inbox; not offered yet.
- `jira::preferences::set-language` — the language Jira shows the person; not offered yet.
- `jira::automation::rules::list`, `jira::automation::rules::run`, `jira::automation::rules::set-enabled` — automation rules: list, run a manual one on issues, turn one on or off; not offered yet.
