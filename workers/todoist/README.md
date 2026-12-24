# todoist

Todoist's tasks, projects, sections, labels, comments, reminders and filters as functions on the engine, for any Todoist account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect). It is the first service built on connect and the one to copy for the next.

The worker holds no token. It tells connect how Todoist signs people in, and sends every request through `connect::request`, which adds the account's token and renews it.

## Install

```sh
iii call compose::add worker=todoist worker=connect
```

## Quickstart

With an account connected (below):

```sh
iii call todoist::tasks::list filter='today | overdue'
# { "tasks": [ { "id": "…", "content": "…", "due": { "date": "2026-12-08", … }, "priority": 1, … } ], "next_cursor": null }

iii call todoist::tasks::create content='Water the plants' due_string=tomorrow
# { "id": "…", "content": "Water the plants", "due": { "date": "2026-12-09", "string": "tomorrow", … }, "checked": false, … }
```

## Configuration

Four settings, all for the task event (changed with `configuration::set` on the entry `default-todoist` in the default Compose namespace (`todoist` when started directly)):

| Setting | Default | Means |
| --- | --- | --- |
| `poll_seconds` | `60` | Seconds between two questions to Todoist while something observes `todoist::on-task-changed` (10 to 3600). Todoist allows 1000 a quarter hour per person. |
| `event_attempts` | `5` | Looks a task change may stay due (its call timed out, or it was sent and its record not saved) before it is passed over with `gave_up` on the poll's wide event; a call the engine refused does not count (1 to 100) |
| `due_limit` | `1000` | How many task changes may wait to be sent before a look is held: the cursor stays and the poll's wide event says `due_full` until they go out (1 to 100000) |
| `events_account` | `""` | The connected account whose tasks the event reports; empty for the default account. |

Todoist accounts are connected through `connect`.

With both workers running, open the Connections page in iii's console, press **Connect Todoist** and agree at Todoist. Todoist lets an app register itself, so there is no OAuth app to create and nothing to configure.

Add a second account on the same row. It has to be a different Todoist login: sign out of Todoist in the browser first, or Todoist signs the first one in again and connect refuses it.

```sh
iii call connect::accounts::sign-in service=todoist account=work   # the link to open
```

## Functions

Every function takes `account`, the name of a connected Todoist account, and uses the default account without it. Reads are marked `readOnly` on their contracts and listed in `iii-permissions.yaml`.

What may tell somebody else is a function of its own. In a shared project (or a team's, a public one, or any Todoist says too little about) everyone sees what is done, but Todoist tells people only of some of it:

- **Adding and changing a task** tells nobody, so it runs there as anywhere. Neither can assign the task to anyone. Todoist documents `+name` in a title for its Quick Add only, which this worker doesn't use; should it give a task to someone all the same, the answer says whom in `given_to` and the wide event has `todoist.given_to_someone`.
- **Completing and reopening** a task may tell whoever made it, assigned it or has it. `::close` and `::reopen` run when all of those are the person. Otherwise they refuse with `ServiceRefused`, status 403, having done nothing; so they do when Todoist does not say, when completing would take sub-tasks along, and when a sub-task to reopen has a task above it. Reopening a task in an archived section brings the section back, in a shared project for everyone.
- **A comment** can be read by everyone who sees the project, and Todoist may tell everyone in it, so `todoist::comments::create` refuses a shared one.

The `-shared` function beside each of those three does it there, once per call the person approved: they read the project's name and the task's title, and of a comment who sees the project (`visibility_now`), which the call gives and the worker checks against Todoist before it does anything.

What reaches a person, lets others see something, or takes something others share away for good, is a send (`onBehalf: "sends"`, marked **asks** below): it runs only after the person approves exactly that call in approval-gate ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)), and otherwise fails with `NeedsPersonApproval` and sends nothing. An id says nothing to a person, so each of those calls also carries what the thing is called now: `name_now`, `task_now`, the names of every project below one (`sub_projects`), how many open tasks are below one (`sub_tasks`) or in a section (`open_tasks`), who sees a project, or will (`visibility_now`), or how a comment begins, how much follows and the file attached to it (`starts_with`, `more_characters` and `file_name`, as `todoist::comments::get` gives them). The person reads it, and the worker checks it against Todoist before it changes anything. The gate shows 256 characters of a line, so a long text is shortened there, with what the call does first; the name and email of who gets a task are never shortened, and `todoist::tasks::assign` refuses the few that are too long to show. Put these functions in approval-gate's `always_ask`.

Every other write can be taken back and runs without asking, though others in a shared project may notice it. An update hands back what it replaced as `before`, a text empty where there was none: give it back to undo the change. An answer that is lost loses it too, so read the thing first when that matters, and look whether the change happened before making it again.

An old date takes some care, since `before.due` has Todoist's own words, and "tomorrow" is another day by the time they are given back:

- One that does not repeat goes back as `due_date`, with the `date` it had. One with a time in a zone of its own keeps its moment and takes the person's zone.
- One that repeats goes back as `due_string`, its `string` with the day it was due: `every friday starting 25 Dec 2026`. The `date` alone would end the repeating. Look at the `due` in the answer: `starting` is English, and Todoist does not say what it makes of it beside words in another language, or of a day that has passed already.
- A task that was not due (`null`) goes back as `due_string: "no date"`, which [Todoist's own SDK](https://github.com/Doist/todoist-sdk-typescript) documents for clearing a date. Leaving the date out leaves it as it is.

Completing a task that repeats moves it to its next date, which reopening does not undo, so `todoist::tasks::close` hands the old date back the same way.

Todoist documents the empty text as clearing a filter's notes and `null` as clearing a section's, which this worker sends for an empty text; for the notes of a project or a task it does not say, so look at the `description` in the answer. A comment cannot be made empty.

Three functions look first, and fail with `AsksFirst` before anything is changed, naming the one that asks:

- `todoist::projects::archive`, for a workspace's project, which goes away for everyone who sees it, and when Todoist does not say whose it is: `todoist::projects::archive-shared`. A personal project goes away for the person alone, and [others it is shared with keep it](https://developer.todoist.com/api/v1/), so it runs; when projects are below it, or it is below another and would lose its place, that is `todoist::projects::archive-whole`, which takes personal projects only. When Todoist's list does not have the project, or does not say what one in it is below, nothing is done (`ServiceRefused`, 409); nor when others are below a project Todoist does not say whose it is: archive those first.
- `todoist::projects::unarchive`, for a workspace's project, which others see again, and when Todoist does not say whose it is: `todoist::projects::unarchive-shared`. A personal project comes back for the person alone. Either refuses a project that is not archived (`ServiceRefused`, 409).
- `todoist::sections::archive`, when the section has open tasks: `todoist::sections::archive-whole`. Archiving a section completes its open tasks, and [they stay completed when it comes back](https://www.todoist.com/help/articles/introduction-to-sections-rOrK0aEn). Its answer names them as `completed_tasks`, so that they can be reopened.

`todoist::reminders::delete` and `todoist::filters::delete` reach nobody else but delete for good (`onBehalf: "deletes_for_good"`), so they ask the same way, and check the words the person read before anything goes: put them in `always_ask` too.

| Function | Does |
| --- | --- |
| `todoist::tasks::list` | Open tasks, by project, section, label or Todoist filter |
| `todoist::tasks::get` | One task |
| `todoist::tasks::list-completed` | Tasks completed between `since` and `until` (at most three months apart), by project, section, parent or filter |
| `todoist::tasks::create` | Add a task |
| `todoist::tasks::update` | Change a task's fields |
| `todoist::tasks::close`, `todoist::tasks::reopen` | Complete a task, or undo that |
| `todoist::tasks::close-shared`, `::reopen-shared` | The same in a shared project where Todoist may tell somebody else (**asks**) |
| `todoist::tasks::assign` | Give a task in a shared project to someone, or to nobody (**asks**) |
| `todoist::tasks::delete` | Remove a task for good, with those below it, open and completed, in any project (**asks**) |
| `todoist::projects::list`, `todoist::projects::get`, `todoist::projects::list-archived` | Projects, and the archived ones |
| `todoist::projects::create` | Make a project of the person's own |
| `todoist::projects::update` | Rename a project, or change its notes, color, view or favorite |
| `todoist::projects::archive` | Put away a personal project that has none below it and is below none, for the person alone |
| `todoist::projects::archive-shared` | Put away a workspace's project, for everyone who sees it (**asks**) |
| `todoist::projects::archive-whole` | Put away a personal project, a sub-project too, with every project below it (**asks**) |
| `todoist::projects::unarchive` | Take one personal project out of the archive, alone and below no other |
| `todoist::projects::unarchive-shared` | Take a workspace's project out of the archive, where others see it again (**asks**) |
| `todoist::projects::delete` | Remove a project for good, with every project below it and all their sections and tasks (**asks**) |
| `todoist::collaborators::list` | Who a project is shared with |
| `todoist::sections::list`, `todoist::sections::get`, `todoist::sections::list-archived` | Sections, of one project or all, and a project's archived ones |
| `todoist::sections::create`, `todoist::sections::update` | Add a section to a project, or change its name or notes |
| `todoist::sections::archive` | Put away a section without open tasks |
| `todoist::sections::archive-whole` | Put away a section with open tasks, which completes them (**asks**) |
| `todoist::sections::unarchive` | Bring a section back; its tasks stay completed |
| `todoist::sections::delete` | Remove a section for good, with its tasks (**asks**) |
| `todoist::labels::list`, `todoist::labels::get` | Personal labels |
| `todoist::labels::create` | Make a personal label |
| `todoist::labels::update` | Rename a label, or change its color or favorite |
| `todoist::labels::delete` | Remove a label for good, from every open task too (**asks**) |
| `todoist::comments::list`, `todoist::comments::get`, `todoist::comments::create` | Comments on a task or a project |
| `todoist::comments::create-shared` | Comment on a shared project or a task in one (**asks**) |
| `todoist::comments::update` | Replace a comment's text (**asks**) |
| `todoist::comments::delete` | Remove a comment for good (**asks**) |
| `todoist::reminders::list`, `todoist::reminders::get` | Reminders, of one task or all |
| `todoist::reminders::create`, `todoist::reminders::update` | Remind the person of a task, or change when |
| `todoist::reminders::delete` | Remove one of the person's reminders for good (**asks**) |
| `todoist::filters::list` | Saved filters, each with its query |
| `todoist::filters::create`, `todoist::filters::update` | Save a filter, or change it |
| `todoist::filters::delete` | Remove a saved filter for good (**asks**) |

Deleting a project needs the right `project:delete`, which connect has asked Todoist for only since this worker had the function: an account connected before gets `SignInRequired` with the link to sign in again. Todoist deletes a workspace's project only for its admin and only once it is archived. Reminders, filters and the number of labels depend on the person's Todoist plan; Todoist refuses what it does not include (`ServiceRefused`, 403).

Not here: reminders at a place, reminding someone else, a workspace's shared filters, folders, inviting people to a project (Todoist takes it only on its sync endpoint), and changing the order of projects, sections and labels.

```sh
pnpm --filter connect dev
pnpm --filter todoist dev
pnpm call todoist::tasks::list '{"filter":"today | overdue"}'
pnpm call todoist::tasks::list-completed '{"since":"2026-12-01T00:00:00Z","until":"2026-12-08T00:00:00Z"}'
pnpm call todoist::tasks::create '{"content":"Water the plants","due_string":"tomorrow","account":"work"}'
```

## Events

| Event | Reports |
| --- | --- |
| `todoist::on-task-changed` | A task created, changed, completed or deleted in the account `events_account` names: `kind`, `task_id`, `project_id`, `account`, `at` and `event_id`. Never the task's content: read it with `todoist::tasks::get`. |
| `todoist::tasks::on-event` | A task one chat watches (`todoist::tasks::watch`) changed, or its watch ended: `watch_id`, `items`, `final_event`, `stopped_because`, `snapshot` (ids, day, priority, state) and `event_id`. Each item has its own `event_id` and a `kind`: `rescheduled`, `moved`, `priority_changed`, `completed_once` (a repeating task), and at the end `completed` or `gone`. Never the task's words |

Observe `todoist::on-task-changed`, filtering on `input.kind` or `input.project_id`:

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

Todoist cannot reach an engine on a private network, so the worker asks Todoist's sync endpoint what changed since its last sync token, every `poll_seconds`, but only while something observes the event: one request per tick however many observe it, and none while nobody does. `todoist::on-task-changed::poll` is that tick; call it to look now. Its wide event names the task ids and kinds it found, never their content. A refusal from Todoist (429, 5xx) doubles the wait, up to 30 minutes.

What a subscriber may rely on:

- **At least once.** The sync token in `state` (`changes` / `todoist::on-task-changed`) moves only after every change of a poll was sent, so a crash in between sends them again: act once per `event_id`. It is the account, the task and Todoist's own time of the task's last change (`<account>/<task>/deleted/<time>` for a deletion, so a task deleted, restored and deleted again is sent twice), so it is the same in every copy of the worker and whichever sync token the change came after. A task Todoist answers without any time is not sent; the poll's wide event names it under `unreadable`.
- **Oldest first** within one poll. Several changes to one task between two polls arrive as one, named by the most final of them: `deleted`, then `completed`, then `created`, then `changed`.
- **While nothing observes, nothing is lost.** The token stays where it was, and the first subscriber back gets what changed meanwhile. While others observe, one that is away misses what they got (iii delivers at most once to each observer).
- **Across restarts** of the worker, a subscriber or the engine it resumes from the stored token. The very first poll only marks where now is; older tasks are read with `todoist::tasks::list`. So does a poll after `events_account` names another account (`account_changed` on the poll's wide event), and one that Todoist answers with everything because it dropped the token (`token_dropped`): what changed in between is not reported.
- **Bounded.** A change whose call the engine refused stays due until it goes out. One whose call timed out, or that was sent and whose record could not be saved, is sent again on at most `event_attempts` looks, then passed over with `gave_up` on the poll's wide event. While `due_limit` or more changes wait, the look is held: the cursor stays, the poll says `due_full`, and they go out from there once the engine takes them.
- **Gone with the account.** The cursor and what is due behind it name the account they were read from, and are deleted from `state` when the person removes the account on Connections, through [`removed-accounts`](https://github.com/JustYannicc/iii-workers/tree/main/packages/removed-accounts); a rename or a new sign-in deletes nothing, though a look after a rename starts again from now (`account_changed`). What is kept of a watch goes the same way, after a last event (`stopped_because: "unreadable"`) to whoever still observes it.
- `kind` is `created` when Todoist added the task after the newest time it had recorded at the previous poll, `completed` when it was completed after it, `deleted`, and otherwise `changed` (edited, moved, rescheduled, reopened). Todoist's own times are compared; only when a first answer carries no time of Todoist's does the worker's clock stand in.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Todoist account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked or can no longer be renewed | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Todoist or connect could not be reached; the sign-in is kept | Try a read again later. A change may have happened: look first, and only then make it again |
| `ServiceRefused` | Todoist answered with an error, such as 404 for an unknown task; or somebody else may be told (403), or the title or name given is not Todoist's, or it does not say what is below a project (409), and nothing was done | Read its `reason` |
| `NeedsPersonApproval` | A function that asks was called without the person's approval of exactly that call; nothing was sent | Ask again in a way the person can approve |
| `NotWhatWasApproved` | The id names something else than the call says; nothing was changed. `reason`: `reads_otherwise`, `sub_projects_differ`, `sub_tasks_differ`, `open_tasks_differ`, `seen_by_others`, `not_among_collaborators`, or `not_there` for a filter the account does not have | Read it again and ask with what it is called now |
| `AsksFirst` | The change belongs to a function that asks; nothing was changed. `reason`: `projects_below`, `below_another`, `tasks_open`, `others_lose_it` or `others_see_it` | Call the function in `function_id`, which asks the person |
| `NotTheirReminder` | The reminder goes to someone else in a shared project; nothing was changed | The person changes it in Todoist |
| `OtherKindOfReminder` | Minutes were given for a reminder at a set time, or a time for one before its task; nothing was changed | Make a new one and delete this one |
| `UnexpectedAnswer` | Todoist answered with something this worker cannot read | For a change, look before sending it again: it may have happened |

## Writing the next service

1. Start with `pnpm new-service <service> <Name>`, which names the package `<service>`.
2. Describe the service in `src/service.ts`: where it signs people in, which scopes, whether its refresh tokens rotate, its API's origin, and the request that says who signed in. Ask for every scope the service gives a person, not only what today's functions use: adding one later means every connected account signs in again. [connect's README](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#adding-a-service) explains each field, including what to do when the service does not let an app register itself.
3. Write one contract per operation in `src/contracts.ts`. Name functions `<service>::<things>::<verb>` with the verbs `list`, `get`, `create`, `update`, `delete`, plus the service's own where it has them (`close`). Give every input `account` and every output a schema of the fields you stand behind.
4. Implement each with one `todoist.send(…)`, decoded with `todoist.as(schema)`.
5. Test the handlers against a stand-in for `connect::request`, as `tests/tasks.test.ts` does.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Todoist signs people in and where its API lives |
| `src/contracts.ts` | The functions' contracts, those in the files below included |
| `src/project-contracts.ts` and its siblings for tasks given or deleted, sections, labels, comments, reminders and filters | The contracts of the changes, one file per thing |
| `src/fields.ts`, `src/shapes.ts` | The fields and failures the contracts share; what Todoist answers |
| `src/tasks.ts`, `src/projects.ts` | The handlers: tasks; the lists of projects, sections, labels and comments |
| `src/project-changes.ts` and its siblings, `src/reminders.ts`, `src/filters.ts` | The handlers of the changes |
| `src/when.ts` | When a reminder goes off, in plain words |
| `src/asks-first.ts` | How a function that runs refuses what belongs to one that asks |
| `src/approved.ts` | Checking that an approved call's id names what the person read, and the words an update replaces |
| `src/words.ts` | The line the person reads, shortened until the gate shows all of it |
| `src/places.ts` | Who may be told of a change, and the refusal when that is somebody else |
| `src/shared.ts` | What may tell somebody else, and the line the person approving one reads |
| `src/events.ts` | `todoist::on-task-changed` and the sync poll behind it |
| `src/settings.ts` | The event's settings: how often, which account |
| `live/` | The event's proof on a scratch engine: a stand-in for connect and Todoist, a subscriber that knows only the event, and restarts of each side and of the engine |
| `tests/` | The handlers against a stand-in for connect |
