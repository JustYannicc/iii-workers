---
name: todoist
description: >-
  Reads and changes a person's Todoist: tasks, projects, sections, labels, comments, reminders and saved filters, for any of their connected Todoist accounts, and tells automations when a task is created, changed, completed or deleted. Use it when a person asks what is on their list, wants something added, changed or finished, or when an automation needs their tasks or should start from a change to one.
---

# todoist

This worker turns Todoist into functions. Each one acts in one Todoist account that a person connected by signing in through `connect`; the worker itself holds no token. A person can connect several accounts and give each a name, such as `personal` and `work`. Every function takes that name as `account`, and uses the person's default account when it is left out.

Use it for Todoist and nothing else: it knows Todoist's own vocabulary (projects, sections, labels, priorities from 1 to 4, due dates written the way a person says them). It needs `connect` running on the same engine and at least one connected Todoist account.

## When to Use

- A person asks what they have to do: `todoist::tasks::list` with a `filter` such as `today | overdue`.
- A person asks what they got done, for a review or a report: `todoist::tasks::list-completed` with `since` and `until`.
- You need a project's structure, or the names to filter by: `todoist::sections::list` and `todoist::labels::list`.
- A person asks to add, reword, reschedule, finish or delete a task.
- A person wants a project, section, label or saved filter made, renamed, put away or deleted, or a reminder about a task.
- You need the tasks or comments of one project, for a summary or a report.
- A person has more than one Todoist account and names which one: pass it as `account`.
- A function fails with `AccountNotFound` or `SignInRequired`: both carry a `sign_in_url`. Give that link to the person; nothing else fixes it.
- A change fails with `UnexpectedAnswer`, `ServiceUnavailable`, or a `ServiceRefused` whose reason says that nobody can tell (a server error), or times out: read the task back before sending the change again, because it may have gone through.
- An automation should start when a task is added, finished or changed: observe `todoist::on-task-changed`, never poll `todoist::tasks::list`.

## Boundaries

- It cannot connect an account. That is a person signing in through the link `connect::accounts::sign-in` returns.
- If a filtered request fails with 400 or 422, check the syntax and names. A filter is Todoist's own query language (`today`, `#Work & p1`, `@label`), not free text search.
- `todoist::tasks::delete` removes a task for good. To mark one done, use `todoist::tasks::close`.
- `todoist::projects::delete`, `todoist::sections::delete`, `todoist::labels::delete`, `todoist::comments::delete`, `todoist::reminders::delete` and `todoist::filters::delete` cannot be undone either. A project takes every project below it along, a section or project its tasks, a task the completed ones below it too: offer archiving first.
- The functions marked "asks the person" below, and the `-shared` ones, refuse with `NeedsPersonApproval` until the person approves exactly that call. The rest run without asking.
- Those that ask take the thing's words as they are now, which the person reads: `name_now`, `sub_projects` (every project below it, by name), `sub_tasks` (how many open tasks are below it), `open_tasks` (how many are in the section), `visibility_now` (who sees the project, or will), `starts_with`, `more_characters` and `file_name` as `todoist::comments::get` gives them, `task_now` and `when_now`. `NotWhatWasApproved` says why they did not hold; read the thing again.
- `AsksFirst` means that nothing was changed and names the function that asks: `todoist::projects::archive` fails with it for a workspace's project, and when projects are below it or it is below another, `todoist::projects::unarchive` for a workspace's project, and `todoist::sections::archive` for a section with open tasks.
- Archiving a section completes its open tasks, which stay completed when it is unarchived: `completed_tasks` in the answer of `todoist::sections::archive-whole` names them, and `todoist::tasks::reopen` opens each again. `todoist::projects::unarchive` brings back one project alone, below no other.
- An update hands back what it replaced as `before`: give it back to undo the change. Read the thing first when that matters, since an answer that is lost loses it. An old date goes back as `due_date` with `before.due.date`, never with its words ("tomorrow" is another day by now); one that repeats goes back as `due_string`, its `string` with the day it was due (`every friday starting 25 Dec 2026`), and look at the `due` in the answer, since words in another language or a day that has passed can come out otherwise. A task that was not due (`null`) goes back as `due_string: "no date"`. Completing a repeating task moves it on, and hands its old date back the same way.
- `given_to` in the answer of a new or changed task means someone has it now though the call named nobody, perhaps the person themselves: tell the person.
- Reminders go to the person alone, never to someone else, and not at a place. It does not invite people to a project or change the order of things.
- `todoist::tasks::list-completed` takes full date-times (`2026-12-01T00:00:00Z`); `until` is exclusive, and Todoist refuses a range longer than three months. Ask for a long stretch in three-month pieces.
- Adding and changing tasks works in shared projects too; the members see it. Commenting there, and completing or reopening a task somebody else made, assigned or has, is refused (`ServiceRefused`, 403, nothing done), since it may tell them; so is completing one with sub-tasks, reopening one under another task, and one Todoist says too little about. Use the named `-shared` function with approval if offered. Otherwise ask the person to make the change in Todoist. Give it the project's name, and for a task its title, exactly as Todoist has them, since that is what the person reads; a wrong one is refused with 409.
- A write refuses a call with a field it does not take ("it takes no field …") and changes nothing: correct the name and call again.
- Every write acts in the person's name, and others see it in a shared project.
- Lists come in pages: pass `next_cursor` back as `cursor` until it is null.

## Functions

- `todoist::tasks::list` — open tasks, optionally of one project, section or label, or matching a Todoist filter.
- `todoist::tasks::get` — one task by id. Task answers include `url` and, when known, `deadline`, `duration` and `responsible_uid` (match to collaborators, null for unassigned).
- `todoist::tasks::list-completed` — tasks completed between two moments, optionally of one project, section or parent, or matching a filter.
- `todoist::tasks::create` — add a task, with an optional project, due date, priority and labels.
- `todoist::tasks::update` — change fields of a task; the rest stay.
- `todoist::tasks::close` and `todoist::tasks::reopen` — complete a task, or undo that.
- `todoist::tasks::close-shared` and `todoist::tasks::reopen-shared` — the same for a task in a shared project that somebody else has to do with, once the person approves the call.
- `todoist::tasks::move` — move a task and its sub-tasks privately. Give one of `project_id`, `section_id` or `parent_id`.
- `todoist::tasks::move-shared` — asks the person if either project may be shared. Supply `title`, `project_name`, `to_project_name`, destination `visibility_now` and, for a section or parent, `to_name`.
- `todoist::tasks::move-shared::describe` — the approval card shows who can see the task after the move.
- `todoist::tasks::assign` — give a task in a shared project to someone, or to nobody; asks the person.
- `todoist::tasks::delete` — remove a task for good, with those below it; asks the person.
- `todoist::projects::list`, `todoist::projects::get` and `todoist::projects::list-archived` — the account's projects, one of them, or the archived ones.
- `todoist::projects::create` — make a project of the person's own.
- `todoist::projects::update` — rename a project or change its notes, color, view or favorite.
- `todoist::projects::archive` and `todoist::projects::unarchive` — put away a personal project with none below it, or bring one back, alone.
- `todoist::projects::archive-shared` — put away a workspace's project for everyone who sees it; asks the person.
- `todoist::projects::unarchive-shared` — bring back a workspace's project, which others see again; asks the person.
- `todoist::projects::archive-whole` — put away a personal project with every project below it; asks the person.
- `todoist::projects::delete` — remove a project for good, with every project below it and all their tasks; asks the person.
- `todoist::collaborators::list` — who a project is shared with.
- `todoist::sections::list`, `todoist::sections::get` and `todoist::sections::list-archived` — sections of one project or of all, one of them, or a project's archived ones.
- `todoist::sections::create` and `todoist::sections::update` — add a section, or change its name or notes.
- `todoist::sections::archive` and `todoist::sections::unarchive` — put away a section without open tasks, or bring one back.
- `todoist::sections::archive-whole` — put away a section with open tasks, which completes them; asks the person.
- `todoist::sections::delete` — remove a section for good with all its tasks; asks the person.
- `todoist::labels::list` and `todoist::labels::get` — the account's personal labels, the names `@label` filters use.
- `todoist::labels::create` and `todoist::labels::update` — make a personal label, rename or recolor one.
- `todoist::labels::delete` — remove a label for good, from every open task too; asks the person.
- `todoist::comments::list`, `todoist::comments::get` and `todoist::comments::create` — the comments on a task or a project, one of them, and adding one.
- `todoist::comments::create-shared` — comment on a shared project or a task in one, once the person approves the call.
- `todoist::comments::update` and `todoist::comments::delete` — replace a comment's text, or remove it for good; asks the person.
- `todoist::reminders::list` and `todoist::reminders::get` — reminders of one task or of all, or one of them.
- `todoist::reminders::create`, `todoist::reminders::update` and `todoist::reminders::delete` — remind the person of a task, change when, or remove the reminder for good (asks the person).
- `todoist::filters::list` — saved filters; each `query` is a `filter` for `todoist::tasks::list`.
- `todoist::filters::create`, `todoist::filters::update` and `todoist::filters::delete` — save a filter, change it, or remove it for good (asks the person).
- `todoist::on-task-changed` — observe changes across all connected accounts. Filter on `input.account` to follow one.
- `todoist::tasks::watch` — follow one task for this chat until it is completed or gone; `todoist::tasks::unwatch` stops, `todoist::tasks::watch-status` says how it stands. Observe `todoist::tasks::on-event` first.

## Observing events

To follow one task ("tell me when this is done"), use its watch. What the calls take and say is in their live descriptions; the order matters:

1. Observe `todoist::tasks::on-event` first, with the filter `input.watch_id` on an id you make up, or a change right after the start is lost.
2. Call `todoist::tasks::watch` with the same `watch_id`. If it fails, nothing was started: remove the observer.
3. When you are notified, act on each of `items` you have not seen. An event never has the task's words: read it with `todoist::tasks::get`. Unless `final_event` is true, observe again the same way before your turn ends, then call `todoist::tasks::watch-status`.
4. If the watch has ended meanwhile, act on what is in `untold`. After `no_observer` you were away too long: call `watch` again with the same `watch_id`, and skip what it names once more.
5. After changing the task yourself, call `watch` again with the same `watch_id`, so your own change does not come back as an event.

`todoist::on-task-changed` is called once per task created, changed, completed or deleted in any connected account. It carries `kind`, `task_id`, `project_id`, `account`, `at` and `event_id`, never the task's words: read the task with `todoist::tasks::get` using the event’s `account` and `task_id` as `id`. Filter on `input.kind` (`created`, `changed`, `completed`, `deleted`) and `input.project_id` to receive only what you act on.

Todoist cannot push to the engine, so the worker asks Todoist what changed every `poll_seconds` (60) while something observes: an event arrives up to a minute after the change. An event can come twice: act once per `event_id`. While nothing observes, changes wait and arrive when a subscriber is back; while others observe, one that was away misses what they got, so read the current state with `todoist::tasks::list` after a long absence.

```ts
worker.registerFunction("inbox::on-task-done", async ({ input }) => {
  await note(input.task_id);
  return null;
});
worker.observe(
  {
    function_id: "todoist::on-task-changed",
    filters: {
      "input.account": { $eq: "work" },
      "input.kind": { $eq: "completed" },
    },
    capture: ["input"],
  },
  "inbox::on-task-done"
);
```
