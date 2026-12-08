# signalbox-todoist

Todoist's tasks, projects and comments as functions on the engine, for any Todoist account connected through [`signalbox-connect`](../connect). It is the first service built on connect and the one to copy for the next.

The worker holds no token and has no settings. It tells connect how Todoist signs people in, and sends every request through `connect::request`, which adds the account's token and renews it.

## Connect an account

With both workers running, open `<public_url>/connect`, press **Connect Todoist** and agree at Todoist. Todoist lets an app register itself, so there is no OAuth app to create and nothing to configure.

A second account is the same button with another name. It has to be a different Todoist login: sign out of Todoist in the browser first, or Todoist signs the first one in again and connect refuses it.

```sh
pnpm call connect::accounts::sign-in '{"service":"todoist","account":"work"}'   # the link to open
```

## Functions

Every function takes `account`, the name of a connected Todoist account, and uses the default account without it.

| Function | Does |
| --- | --- |
| `todoist::tasks::list` | Open tasks, by project, section, label or Todoist filter |
| `todoist::tasks::get` | One task |
| `todoist::tasks::create` | Add a task |
| `todoist::tasks::update` | Change a task's fields |
| `todoist::tasks::close`, `todoist::tasks::reopen` | Complete a task, or undo that |
| `todoist::tasks::delete` | Remove a task for good |
| `todoist::projects::list`, `todoist::projects::get` | Projects |
| `todoist::comments::list`, `todoist::comments::create` | Comments on a task or a project |

```sh
pnpm --filter signalbox-connect dev
pnpm --filter signalbox-todoist dev
pnpm call todoist::tasks::list '{"filter":"today | overdue"}'
pnpm call todoist::tasks::create '{"content":"Water the plants","due_string":"tomorrow","account":"work"}'
```

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Todoist account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked or can no longer be renewed | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Todoist or connect could not be reached; the sign-in is kept | Try again later |
| `TodoistRefused` | Todoist answered with an error, such as 404 for an unknown task | Read its `reason` |
| `UnexpectedAnswer` | Todoist answered with something this worker cannot read | For a change, look before sending it again: it may have happened |

## Writing the next service

1. Start with `pnpm new-service <service> <Name>`, which names the package `<service>`.
2. Describe the service in `src/service.ts`: where it signs people in, which scopes, whether its refresh tokens rotate, its API's origin, and the request that says who signed in. Ask for the scopes the functions need and no more: adding one later means every connected account signs in again. [connect's README](../connect/README.md#adding-a-service) explains each field, including what to do when the service does not let an app register itself.
3. Write one contract per operation in `src/contracts.ts`. Name functions `<service>::<things>::<verb>` with the verbs `list`, `get`, `create`, `update`, `delete`, plus the service's own where it has them (`close`). Give every input `account` and every output a schema of the fields you stand behind.
4. Implement each with one call through `src/api.ts`.
5. Test the handlers against a stand-in for `connect::request`, as `tests/tasks.test.ts` does.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Todoist signs people in and where its API lives |
| `src/contracts.ts` | The functions' contracts and the shapes of a task, a project and a comment |
| `src/api.ts` | One Todoist call through connect |
| `src/tasks.ts`, `src/projects.ts` | The handlers |
| `tests/` | The handlers against a stand-in for connect |
