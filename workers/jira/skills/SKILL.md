---
name: jira
description: >-
  Finds, reads, creates, changes, transitions, comments on and deletes Jira issues in a person's Atlassian account. Use it when a person asks about their tickets, wants one created or moved, or an automation needs the state of work in Jira.
---

# jira

This worker works with Jira Cloud. Each function acts as one Atlassian account that a person connected through `signalbox-connect`; the worker itself holds no token. A person can connect several accounts and give each a name, such as `work`. Every function takes that name as `account`, and uses the default account when it is left out.

One account can reach several Jira sites. Every function also takes `site`: a site's name (`example`), address (`example.atlassian.net`) or cloud id. Leave it out when the account reaches one site or the worker's `default_site` setting names one.

It needs `signalbox-connect` running on the same engine and an Atlassian account with Jira turned on.

## When to Use

- A person asks what they are working on: `jira::issues::search` with JQL such as `assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC`.
- A person names an issue (`PROJ-12`): `jira::issues::get`, then `jira::comments::list` for the discussion.
- A person wants an issue created: `jira::projects::list` for the project key, `jira::issue-types::list` for its types, `jira::create-fields::list` for required fields, then `jira::issues::create`.
- A person says an issue is done or started: `jira::issues::transition` with `to` set to the target status, such as `Done`. `jira::transitions::list` shows what is possible now.
- A person wants someone assigned: `jira::users::search` for the account id, then `jira::issues::update` with `assignee_id`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries. If the reason says Jira is not turned on, the link turns it on.
- A function fails with `SiteNotFound`: ask which site, or pass one from `jira::sites::list`.

## Boundaries

- Creating, changing, transitioning, commenting and deleting act in the person's name and colleagues see them. Confirm with the person before any of them; deleting cannot be undone.
- JQL must be bounded: Jira refuses a query without a restriction such as `project = X` or `assignee = currentUser()`.
- Descriptions and comments are plain text both ways. Blank lines part paragraphs; Jira's rich formatting, mentions and tables are read as text and not written.
- Custom fields are set through `fields` by id, in Jira's own shape: `{"customfield_10020": [{"id": "100"}]}`. `jira::create-fields::list` gives the ids and allowed values.
- Search results come in pages: pass `next_page_token` back as `page_token` until it is null. Comments and projects page with `next_start_at` as `start_at`.
- It does not upload attachments, log work, manage sprints or boards, or change Jira's configuration.

## Functions

- `jira::sites::list` — the Jira sites the account reaches.
- `jira::issues::search` — issues matching JQL, with key, summary, status, type, priority, assignee and project.
- `jira::issues::get` — one issue with its description as text, labels, dates, parent and subtasks.
- `jira::issues::create` — a new issue in a project.
- `jira::issues::update` — change summary, description, assignee, priority, labels, due date or any field.
- `jira::issues::delete` — delete an issue for good.
- `jira::transitions::list` — the transitions an issue can take now.
- `jira::issues::transition` — move an issue by transition name or id, or by the status it moves to, optionally with a comment.
- `jira::comments::list` — comments on an issue, newest first.
- `jira::comments::create` — add a comment.
- `jira::comments::update` — replace a comment's text.
- `jira::comments::delete` — delete a comment.
- `jira::projects::list` — projects the account can see.
- `jira::issue-types::list` — the issue types a project can create.
- `jira::create-fields::list` — the fields of an issue type when creating, which are required and their allowed values.
- `jira::users::search` — people by name or email, for their account id.
