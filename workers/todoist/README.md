# signalbox-todoist

Todoist's tasks, projects, sections, labels and comments as functions on the engine, for any Todoist account connected through [`signalbox-connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect). It is the first service built on connect and the one to copy for the next.

The worker holds no token and has no settings. It tells connect how Todoist signs people in, and sends every request through `connect::request`, which adds the account's token and renews it.

## Install

```sh
iii call compose::add worker=signalbox-todoist worker=signalbox-connect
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

No settings: Todoist accounts are connected through `signalbox-connect`.

With both workers running, open `<public_url>/connect`, press **Connect Todoist** and agree at Todoist. Todoist lets an app register itself, so there is no OAuth app to create and nothing to configure.

A second account is the same button with another name. It has to be a different Todoist login: sign out of Todoist in the browser first, or Todoist signs the first one in again and connect refuses it.

```sh
iii call connect::accounts::sign-in service=todoist account=work   # the link to open
```

## Functions

Every function takes `account`, the name of a connected Todoist account, and uses the default account without it. Reads are marked `readOnly` on their contracts and listed in `iii-permissions.yaml`; everything else writes to the person's Todoist and needs approval.

| Function | Does |
| --- | --- |
| `todoist::tasks::list` | Open tasks, by project, section, label or Todoist filter |
| `todoist::tasks::get` | One task |
| `todoist::tasks::list-completed` | Tasks completed between `since` and `until` (at most three months apart), by project, section, parent or filter |
| `todoist::tasks::create` | Add a task |
| `todoist::tasks::update` | Change a task's fields |
| `todoist::tasks::close`, `todoist::tasks::reopen` | Complete a task, or undo that |
| `todoist::tasks::delete` | Remove a task for good |
| `todoist::projects::list`, `todoist::projects::get` | Projects |
| `todoist::sections::list` | Sections, of one project or all |
| `todoist::labels::list` | Personal labels |
| `todoist::comments::list`, `todoist::comments::create` | Comments on a task or a project |

```sh
pnpm --filter signalbox-connect dev
pnpm --filter signalbox-todoist dev
pnpm call todoist::tasks::list '{"filter":"today | overdue"}'
pnpm call todoist::tasks::list-completed '{"since":"2026-12-01T00:00:00Z","until":"2026-12-08T00:00:00Z"}'
pnpm call todoist::tasks::create '{"content":"Water the plants","due_string":"tomorrow","account":"work"}'
```

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Todoist account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked or can no longer be renewed | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Todoist or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Todoist answered with an error, such as 404 for an unknown task | Read its `reason` |
| `UnexpectedAnswer` | Todoist answered with something this worker cannot read | For a change, look before sending it again: it may have happened |

## Writing the next service

1. Start with `pnpm new-service <service> <Name>`, which names the package `<service>`.
2. Describe the service in `src/service.ts`: where it signs people in, which scopes, whether its refresh tokens rotate, its API's origin, and the request that says who signed in. Ask for the scopes the functions need and no more: adding one later means every connected account signs in again. [connect's README](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#adding-a-service) explains each field, including what to do when the service does not let an app register itself.
3. Write one contract per operation in `src/contracts.ts`. Name functions `<service>::<things>::<verb>` with the verbs `list`, `get`, `create`, `update`, `delete`, plus the service's own where it has them (`close`). Give every input `account` and every output a schema of the fields you stand behind.
4. Implement each with one `todoist.send(…)`, decoded with `todoist.as(schema)`.
5. Test the handlers against a stand-in for `connect::request`, as `tests/tasks.test.ts` does.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Todoist signs people in and where its API lives |
| `src/contracts.ts` | The functions' contracts |
| `src/shapes.ts` | What Todoist answers: a task, a project, a section, a label, a comment, a page |
| `src/tasks.ts`, `src/projects.ts` | The handlers: tasks; projects, sections, labels and comments |
| `tests/` | The handlers against a stand-in for connect |
