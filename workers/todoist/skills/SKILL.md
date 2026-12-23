---
name: todoist
description: >-
  Reads and changes a person's Todoist: tasks, projects, sections, labels and comments, for any of their connected Todoist accounts, and tells automations when a task is created, changed, completed or deleted. Use it when a person asks what is on their list, wants something added, changed or finished, or when an automation needs their tasks or should start from a change to one.
---

# todoist

This worker turns Todoist into functions. Each one acts in one Todoist account that a person connected by signing in through `connect`; the worker itself holds no token. A person can connect several accounts and give each a name, such as `personal` and `work`. Every function takes that name as `account`, and uses the person's default account when it is left out.

Use it for Todoist and nothing else: it knows Todoist's own vocabulary (projects, sections, labels, priorities from 1 to 4, due dates written the way a person says them). It needs `connect` running on the same engine and at least one connected Todoist account.

## When to Use

- A person asks what they have to do: `todoist::tasks::list` with a `filter` such as `today | overdue`.
- A person asks what they got done, for a review or a report: `todoist::tasks::list-completed` with `since` and `until`.
- You need a project's structure, or the names to filter by: `todoist::sections::list` and `todoist::labels::list`.
- A person asks to add, reword, reschedule, finish or delete a task.
- You need the tasks or comments of one project, for a summary or a report.
- A person has more than one Todoist account and names which one: pass it as `account`.
- A function fails with `AccountNotFound` or `SignInRequired`: both carry a `sign_in_url`. Give that link to the person; nothing else fixes it.
- A change fails with `UnexpectedAnswer` or times out: read the task back before sending the change again, because it may have gone through.
- An automation should start when a task is added, finished or changed: observe `todoist::on-task-changed`, never poll `todoist::tasks::list`.

## Boundaries

- It cannot connect an account. That is a person signing in through the link `connect::accounts::sign-in` returns.
- A filter is Todoist's own query language (`today`, `#Work & p1`, `@label`), not free text search.
- `todoist::tasks::delete` removes a task for good. To mark one done, use `todoist::tasks::close`.
- It does not create or change projects, sections, labels or reminders.
- `todoist::tasks::list-completed` takes full date-times (`2026-12-01T00:00:00Z`); `until` is exclusive, and Todoist refuses a range longer than three months. Ask for a long stretch in three-month pieces.
- Adding and changing tasks works in shared projects too; the members see it. Commenting there, and completing or reopening a task somebody else made, assigned or has, is refused (`ServiceRefused`, 403, nothing done), since it may tell them; so is completing one with sub-tasks, reopening one under another task, and one Todoist says too little about. Use the `-shared` function the refusal names; it runs once the person approved exactly that call. Give it the project's name, and for a task its title, exactly as Todoist has them, since that is what the person reads; a wrong one is refused with 409.
- Which changes need the person's approval outside shared projects is the deployment's choice; deleting is for good, so expect to be asked.
- Lists come in pages: pass `next_cursor` back as `cursor` until it is null.

## Functions

- `todoist::tasks::list` — open tasks, optionally of one project, section or label, or matching a Todoist filter.
- `todoist::tasks::get` — one task by id.
- `todoist::tasks::list-completed` — tasks completed between two moments, optionally of one project, section or parent, or matching a filter.
- `todoist::tasks::create` — add a task, with an optional project, due date, priority and labels.
- `todoist::tasks::update` — change fields of a task; the rest stay.
- `todoist::tasks::close` and `todoist::tasks::reopen` — complete a task, or undo that.
- `todoist::tasks::close-shared` and `todoist::tasks::reopen-shared` — the same for a task in a shared project that somebody else has to do with, once the person approves the call.
- `todoist::tasks::delete` — remove a task for good.
- `todoist::projects::list` and `todoist::projects::get` — the account's projects, or one of them.
- `todoist::sections::list` — the sections of one project, or of all of them.
- `todoist::labels::list` — the account's personal labels, the names `@label` filters use.
- `todoist::comments::list` and `todoist::comments::create` — the comments on a task or a project, and adding one.
- `todoist::comments::create-shared` — comment on a shared project or a task in one, once the person approves the call.
- `todoist::on-task-changed` — the task event: observe it, never call it (only todoist does).

## Observing events

`todoist::on-task-changed` is called once per task created, changed, completed or deleted in the account the worker's `events_account` setting names (the default account unless set). It carries `kind`, `task_id`, `project_id`, `account`, `at` and `event_id`, never the task's words: read the task with `todoist::tasks::get` when you need them. Filter on `input.kind` (`created`, `changed`, `completed`, `deleted`) and `input.project_id` to receive only what you act on.

Todoist cannot push to the engine, so the worker asks Todoist what changed every `poll_seconds` (60) while something observes: an event arrives up to a minute after the change. An event can come twice: act once per `event_id`. While nothing observes, changes wait and arrive when a subscriber is back; while others observe, one that was away misses what they got, so read the current state with `todoist::tasks::list` after a long absence.

```ts
worker.registerFunction("inbox::on-task-done", async ({ input }) => {
  await note(input.task_id);
  return null;
});
worker.observe(
  {
    function_id: "todoist::on-task-changed",
    filters: { "input.kind": { $eq: "completed" } },
    capture: ["input"],
  },
  "inbox::on-task-done"
);
```
