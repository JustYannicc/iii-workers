---
name: signalbox-todoist
description: >-
  Reads and changes a person's Todoist: tasks, projects and comments, for any of their connected Todoist accounts. Use it when a person asks what is on their list, wants something added, changed or finished, or when an automation needs their tasks.
---

# signalbox-todoist

This worker turns Todoist into functions. Each one acts in one Todoist account that a person connected by signing in through `signalbox-connect`; the worker itself holds no token. A person can connect several accounts and give each a name, such as `personal` and `work`. Every function takes that name as `account`, and uses the person's default account when it is left out.

Use it for Todoist and nothing else: it knows Todoist's own vocabulary (projects, sections, labels, priorities from 1 to 4, due dates written the way a person says them). It needs `signalbox-connect` running on the same engine and at least one connected Todoist account.

## When to Use

- A person asks what they have to do: `todoist::tasks::list` with a `filter` such as `today | overdue`.
- A person asks to add, reword, reschedule, finish or delete a task.
- You need the tasks or comments of one project, for a summary or a report.
- A person has more than one Todoist account and names which one: pass it as `account`.
- A function fails with `AccountNotFound` or `SignInRequired`: both carry a `sign_in_url`. Give that link to the person; nothing else fixes it.
- A change fails with `UnexpectedAnswer` or times out: read the task back before sending the change again, because it may have gone through.

## Boundaries

- It cannot connect an account. That is a person signing in through the link `connect::accounts::sign-in` returns.
- A filter is Todoist's own query language (`today`, `#Work & p1`, `@label`), not free text search.
- `todoist::tasks::delete` removes a task for good. To mark one done, use `todoist::tasks::close`.
- It does not create or change projects, sections, labels or reminders, and it does not read completed tasks.
- Lists come in pages: pass `next_cursor` back as `cursor` until it is null.

## Functions

- `todoist::tasks::list` — open tasks, optionally of one project, section or label, or matching a Todoist filter.
- `todoist::tasks::get` — one task by id.
- `todoist::tasks::create` — add a task, with an optional project, due date, priority and labels.
- `todoist::tasks::update` — change fields of a task; the rest stay.
- `todoist::tasks::close` and `todoist::tasks::reopen` — complete a task, or undo that.
- `todoist::tasks::delete` — remove a task for good.
- `todoist::projects::list` and `todoist::projects::get` — the account's projects, or one of them.
- `todoist::comments::list` and `todoist::comments::create` — the comments on a task or a project, and adding one.
