# gitlab

GitLab as functions on the engine, for gitlab.com and any GitLab a company runs itself: merge requests and their review, pipelines and jobs with their logs, issues, files and history, attachments, to-dos, CI/CD variables, search, and any other call GitLab's API takes. It is shaped like iii's [`github`](https://github.com/iii-hq/workers/tree/main/github) worker (`mr` where it has `pr`, `pipeline` and `job` where it has `run`), holds no token, and sends every request through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect), which adds the account's.

## Install

```sh
iii call compose::add worker=gitlab worker=connect
```

## Quickstart

With an account connected (below):

```sh
iii call gitlab::mr::list account=work
# { "merge_requests": [ { "iid": 12, "title": "Fix the thing", "detailed_merge_status": "mergeable", … } ] }

iii call gitlab::pipeline::view account=work project=team/engine pipeline_id=900
# { "pipeline": { "status": "failed", … }, "jobs": [ { "id": 5001, "name": "test", "failure_reason": "script_failure", … } ], "more_jobs": false }

iii call gitlab::job::log account=work project=team/engine job_id=5001 lines=50
# { "log": "…\nERROR: Job failed: exit code 1", "total_lines": 812, "truncated": true }
```

## Configuration

Compose uses `default-gitlab` in its `default` namespace, or `<namespace>-gitlab` in another namespace, unless `config_name` is set. Outside Compose, the id defaults to `gitlab`. Change the active id with `configuration::set`; the next call uses the new value, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `perPage` | `20` | How many items a page of a list holds when the caller does not say |
| `logLines` | `200` | How many of the last lines of a job's log `gitlab::job::log` returns when the caller does not say |
| `pollSeconds` | `60` | Seconds between two looks at an account while something observes its [events](#events) (30 to 3600) |
| `eventAccounts` | empty | The accounts that are looked at, by their names on the Connections page; empty for every connected GitLab account |
| `dueLimit` | `1000` | Changes that may wait to go out before a look is held |
| `eventAttempts` | `5` | Tries at a change whose delivery may have landed, before it is passed over |

```json
{ "id": "default-gitlab", "value": { "logLines": 500 } }
```

### Connect an account

Open the Connections page in iii's console and choose GitLab:

1. Give the address: `gitlab.com`, or your company's GitLab.
2. Open the link under the key. It leads to that GitLab's own page for access tokens, with the name and the scope `api` filled in. Set the expiry date as late as GitLab lets you, and create the token.
3. Paste it and press **Connect**. Connect checks it with GitLab and names the account for you.

`api` is everything you can do on that GitLab, reads, writes and Git over HTTPS. Connect an account on each GitLab you use; nobody has to register an OAuth app. A token ends on its expiry date, after a year at most unless the instance allows more. One you made with the link, called `iii`, connect renews by itself in its last month, for as many days as it had and at most 365. Don't use that token anywhere else, since GitLab ends it when it gives the new one. If you change its name, connect leaves it alone. Connect asks GitLab for that date, and Connections says it two weeks ahead, or in the last quarter of a token that lasts less than eight weeks, so you can give a new one in time.

## Functions

Every function takes `account`, the name of a connected GitLab account, and uses the default account without it. Projects and groups are named by full path (`group/subgroup/project`) or numeric id; merge requests and issues by their number in the project (`!12` is `iid: 12`).

A list takes `page` and `per_page`. Pass a numeric `next_page` back as `page`. Keep `per_page`, filters and ordering the same throughout the read. Merge request and issue lists take `order_by` (`created_at` or `updated_at`) and `sort` (`asc` or `desc`), newest created first by default.

Stop at a null `next_page`. If a nonempty page repeats the previous page's IDs in the same order, stop before adding it and report the list as incomplete. Use stable keys such as file paths for entries without IDs. A server can ignore `page`. Each list call sees only its own page, so only the caller can compare it with the previous one. Older workers may omit `next_page`, in which case completeness is unknown.

The worker follows GitLab's `rel="next"` link first, then a nonempty `X-Next-Page` header. If neither names a page, the worker compares the item count with the requested size or the smaller size GitLab reports in `X-Per-Page`. In this case a full page gives the following page number, while a short or empty page gives null. Malformed paging information and a full page at the largest safe page number (9,007,199,254,740,991) fail with `UnexpectedAnswer`.

`gitlab::issue::notes` lists comments and system notes together, oldest first. Use `activity_filter: "only_activity"` for system notes or `"only_comments"` for comments. With `sort: "desc"`, the first page holds the newest notes and each page runs from newest to oldest. Reverse each page for chronological display and prepend older pages.

Merge request and commit diffs keep the Git file modes before and after the change (`a_mode` and `b_mode`) when GitLab supplies them. An empty `diff` can mean only the mode changed or a file was renamed. If the diff is empty and either `too_large` or `collapsed` is true, GitLab withheld the file's diff. This also applies to added, deleted and renamed files.

`gitlab::pipeline::view` and `gitlab::commit::view` read up to ten pages of jobs or changed files. They request 100 items at a time and use the same paging rules, including when GitLab applies a smaller size. If a page may still remain after ten requests, `more_jobs` or `more_diffs` is true.

| Function | Does |
| --- | --- |
| `gitlab::user::view` | Who the connected account is |
| `gitlab::repo::list`, `gitlab::repo::view` | The account's or a group's projects; one project |
| `gitlab::repo::tree`, `gitlab::repo::read` | Files and folders at a path; one file, as text or base64 |
| `gitlab::repo::compare` | The commits and diff between two refs |
| `gitlab::repo::commit` | Commit file changes without a clone, as the Web IDE does |
| `gitlab::repo::archive` | The repository at a ref, as one archive |
| `gitlab::branch::list`, `gitlab::branch::create`, `gitlab::branch::delete` | Branches with their last commit; make or delete one |
| `gitlab::commit::list`, `gitlab::commit::view` | History; one commit with its diff and any per-file `too_large` and `collapsed` flags |
| `gitlab::mr::list`, `gitlab::mr::view` | Merge requests by creation or update time; one with merge status, pipeline, approvals and `changes_count` when available (always text, ending in `+` if capped) |
| `gitlab::mr::diff`, `gitlab::mr::discussions` | Its changes, a page of files at a time, with any per-file `too_large` and `collapsed` flags; its comments and review threads |
| `gitlab::mr::commits` | Its commits, a page at a time. Each has a `committed_date`. If GitLab omits it or leaves it blank, the worker uses `created_at`. If both are missing or blank, the page fails with `UnexpectedAnswer`. |
| `gitlab::mr::create`, `gitlab::mr::edit`, `gitlab::mr::merge` | Open; change, close or reopen; merge now or once the pipeline passes |
| `gitlab::mr::approve` | Approve, or take the approval back |
| `gitlab::mr::comment`, `gitlab::mr::reply` | Comment, on a line of the diff (`line` added, `old_line` removed, both unchanged) or in general; answer or resolve a thread |
| `gitlab::issue::list`, `gitlab::issue::view`, `gitlab::issue::notes` | Issues by creation or update time; one issue; its comments |
| `gitlab::issue::create`, `gitlab::issue::edit`, `gitlab::issue::close`, `gitlab::issue::comment` | Open, change, close (with a comment) and comment |
| `gitlab::upload::create` | Attach a file, as dropping it on an issue or comment does; returns the Markdown to put there |
| `gitlab::pipeline::list`, `gitlab::pipeline::view` | A project's or merge request's pipelines; one with all its jobs |
| `gitlab::pipeline::run`, `gitlab::pipeline::retry`, `gitlab::pipeline::cancel` | Start one on a ref with variables; retry its failed jobs; cancel it |
| `gitlab::job::view`, `gitlab::job::log` | A job; the end of its log without colours |
| `gitlab::job::artifact`, `gitlab::job::artifacts` | A file from a job's artifacts; all of them as one zip |
| `gitlab::job::retry`, `gitlab::job::cancel`, `gitlab::job::play` | Run again; cancel; start a manual job |
| `gitlab::release::list`, `gitlab::release::view` | Releases and their notes |
| `gitlab::search::code`, `gitlab::search::issues`, `gitlab::search::mrs`, `gitlab::search::repos`, `gitlab::search::commits` | Search across GitLab, a group or a project; across a group or GitLab, code and commits need the instance's advanced search |
| `gitlab::todo::list`, `gitlab::todo::done` | The account's to-do list (review requests, mentions, assignments, failed pipelines); mark done |
| `gitlab::event::list` | Activity: the account's, or a project's |
| `gitlab::variable::list`, `gitlab::variable::set`, `gitlab::variable::delete` | CI/CD variables: names and flags, never values; set one that is not a secret (an existing masked or hidden one refuses); delete one |
| `gitlab::api::get` | Any REST read the functions above do not cover; not GraphQL |
| `gitlab::api` | Any REST or GraphQL request; one that would read or send a credential refuses |

**What cannot be done yet.** Each is a function that fails with `NotOffered`, naming why and the route planned, and sends nothing:

| Function | Why not yet | Planned route |
| --- | --- | --- |
| `gitlab::job::terminal` | A job's terminal is a WebSocket session; connect carries one request and its answer | iii's `browser` worker on the job's terminal page |
| `gitlab::token::create` | GitLab shows a new token once, and connect blanks it rather than keeping it | connect writing that field to the secret store and answering with its `secret://` name |
| `gitlab::variable::set` with `masked` | A secret never passes through a function | connect filling a body field from a `secret://` name as it sends |
| `gitlab::job::log`, `gitlab::job::artifact`, `gitlab::job::artifacts`, `gitlab::repo::archive` above 10 MB | Larger than connect hands on | raise connect's `most_answer_megabytes`; a `Range` header per call for logs |

**What no route will do for an agent.** These fail with `NotPossible`, saying why: they hand over or change the account itself, which only the person does, on GitLab's own pages.

| Function | What a person does there |
| --- | --- |
| `gitlab::user::password` | Changes the password |
| `gitlab::user::two-factor` | Turns two-factor sign-in on or off, shows recovery codes |
| `gitlab::user::sign-in` | Signs in, links or unlinks a single sign-on identity; connecting the account here is done on connect's page |

## Events

| Event | Reports |
| --- | --- |
| `gitlab::on-merge-request-changed` | A merge request the account opened, is assigned or was asked to review, in any project: `kind` `created`, `merged`, `closed`, or `changed` for anything else that moves GitLab's change time (a push, a comment, an approval, a label, a reviewer, reopening) |
| `gitlab::on-issue-changed` | An issue the account opened or is assigned, in any project: `kind` `created`, `closed`, `reopened` or `changed`, and `confidential` |
| `gitlab::on-pipeline-finished` | A pipeline the account started, in any project, once it is over: `kind` `succeeded`, `failed` or `canceled`, `pipeline_id`, and `merge_request_iid` where GitLab names one. GitLab 19.3 or later |

Each carries `account`, `project` (its numeric id), `iid` for the first two, `at` (GitLab's time, in UTC) and `event_id`. `by_account` says whether the account itself opened, merged, closed or reopened it, and is left out where GitLab does not say who did, as for `changed`. None carries a title, a text, a label, a branch or a person: read those with `gitlab::mr::view`, `gitlab::issue::view` or `gitlab::pipeline::view`, which take the event's own fields.

```ts
worker.registerFunction("triage::on-failed", async ({ input }) => {
  await triage(input.account, input.project, input.pipeline_id);
  return null;
});
worker.observe(
  {
    function_id: "gitlab::on-pipeline-finished",
    filters: { "input.kind": { $eq: "failed" } },
    capture: ["input"],
  },
  "triage::on-failed"
);
```

GitLab's webhooks belong to one project or group, and need an address GitLab can reach, so the worker asks GitLab's lists across projects every `pollSeconds`, for each event only while something observes it. `<event>::poll` is that look; call one to look now.

| Event | Requests a look, per account | An hour at 60 seconds |
| --- | --- | --- |
| Merge requests | 3: opened, assigned, to review; and 1 for each that is merged or closed without GitLab saying when | 180, seldom more |
| Issues | 2: opened, assigned; and 1 for each open issue that changed, for whether it was reopened | 120 and those |
| Pipelines | 1; up to 3 after an absence | 60 |

gitlab.com's lowest limit is [5,000 requests an hour and 100 a minute](https://docs.gitlab.com/user/gitlab_com/rate_limits/) for a user on Free, so all three take about 7 % of the hour. A GitLab of a company's own has [the limits its administrator set](https://docs.gitlab.com/administration/settings/user_and_ip_rate_limits/), off unless turned on. When GitLab refuses (429, 5xx), that account waits, for each event by itself, as long as GitLab's `Retry-After` asks, and longer after each refusal in a row, up to 30 minutes; the others go on. After an absence the merge requests and issues are read on page by page, one request a look and those for single issues, together up to about 120 a minute while it lasts: past Free's 100, GitLab refuses and the worker waits as above.

What a subscriber may rely on:

- **At least once.** The cursor in `state` moves only after every change behind it was sent: act once per `event_id`. It is the account, the record and GitLab's own time of the change, the same in every copy of the worker.
- **One event for what happened between two looks.** `kind` is the most of it: a merge request opened and merged within the minute comes once, as `merged`. While a long absence is caught up, one that changes again meanwhile can say `created`, `merged`, `closed` or `reopened` twice, under two ids. One closed and reopened, or reopened and closed again, between two looks and within a few minutes of its last event comes as `changed`, since it stands as it did. So does one whose record of openings and closings GitLab would not give, or that a look had no time left to ask about: it asks about single ones for a minute, and one made since the last look is `created` then. A merge GitLab has not dated yet usually comes with the next look.
- **What moves no change time is not reported.** GitLab does not touch a record twice [within a minute](https://gitlab.com/gitlab-org/gitlab/-/blob/master/app/models/concerns/throttled_touch.rb) for a comment, so one right after another change can come without an event of its own. A pipeline's progress and whether a merge request can be merged move none either.
- **What is not reported.** A first look starts from now. Something the account lost access to, that was deleted, or that it is no longer assigned to or asked to review leaves GitLab's lists without a word. Mentions, and merge requests of a group or an approval rule that do not name the account, are in `gitlab::todo::list`. Issues of archived projects are left out by GitLab.
- **Pipelines are the 100 newest the account started,** and GitLab's list holds [only recently created ones](https://docs.gitlab.com/api/pipelines/#list-pipelines), so an old one that is run again may not be reported. One that ends after 100 newer were started, or beyond 300 after an absence (`beyond_newest` on the look's wide event), is not reported. Nor are [child pipelines](https://docs.gitlab.com/api/pipelines/#list-pipelines), those somebody else started on the account's merge request, skipped ones, and ones that wait for a manual job. GitLab 19.3 gives no finish time, so its last change stands in for it. An older GitLab has no such list: the look fails, says so, and is tried again every half hour.
- **While nothing observes, nothing is lost** for merge requests and issues: the first subscriber back gets each one's last change since. While others observe, one that is away misses what they got.
- **An account is a person at one GitLab.** When its name is given to another, the events start from now there (`account_changed`). Renamed, it starts from now under its new name. One that needs a person to sign in is left out until they did, then goes on from where it stood.
- **Gone with the account.** The cursor and what is due behind it are deleted from `state` when the person removes the account on Connections, through [`removed-accounts`](https://github.com/JustYannicc/iii-workers/tree/main/packages/removed-accounts). The cursor holds ids, times and states, never a title or a name.
- **Bounded.** A change the engine refused stays due until it goes out; one that may have been sent is tried `eventAttempts` times, then passed over with `gave_up`. While `dueLimit` changes wait, the look is held and says `due_full`. A record that cannot be read is named under `unreadable` and passed over.

`live/events.ts` proves it on a scratch engine against a GitLab in memory: changes in two accounts, and around a restart of the worker, each once, with no word of theirs in an event, the engine's logs or what is kept. How the lists behave is from GitLab's documentation, its source and public projects; no connected account was used.

## What never comes back

Connect withholds GitLab's credentials from its answers, each field only on the endpoints that carry it, so a field that only shares a name comes back as it is (a DORA metric's `value`, a custom attribute's `value`, a `token` key inside a file):

| Field | Withheld on |
| --- | --- |
| `value` | CI/CD variables: a project's, a group's, the instance's, a pipeline's and a pipeline schedule's |
| `token` | Trigger, deploy, project, group, personal, impersonation and service account tokens, made or rotated; a group's token inventory; cluster agent tokens; runners; the feature flags client |
| `runners_token` | Projects and groups |
| `secret` | OAuth applications, the instance's and a group's |
| `token`, `password`, `api_key`, `api_token` | A project's and a group's integrations |
| The instance's keys and secrets (`akismet_api_key`, `slack_app_secret`, `elasticsearch_password` and others) | The instance's settings, which an admin reads |
| `access_token`, `runners_registration_token` | Every answer |

Two values that are not secrets come back withheld, because their answers carry secrets under the same name: every CI/CD variable's value, masked or not (a `/variables` answer does not say which are secrets; `gitlab::variable::list` gives names and flags), and a pipeline schedule's inputs' values, which share their answer with its variables'.

A path spelled so connect would not match it to its endpoint (`variables.json`, `admin%2Fci%2Fvariables`) is refused before it is sent.

GraphQL can rename any field, so no field list holds there. `gitlab::api` parses the request's documents with graphql-js and refuses, before anything is sent, one that selects a field which can hold a credential, under whatever alias and in whatever fragment: `value`, and any field ending in `token`, `secret`, `password`, `apiKey`, `privateKey`, `signingKey`, `accessKey`, `connectionString` or `credentials`. It also refuses a request it cannot vouch for: a batch with one such document, a query in the address beside a body, or a key GitLab reads another way (`_json`).

**Nothing sends a credential either.** A request through `gitlab::api` that would carry one fails with `NotOffered` before it is sent: a field that connect withholds from that endpoint's answers (a variable's `value` to `/variables`); a field named for a credential anywhere (a webhook's `token`, a runner's registration `token`, an integration's `api_key` or `client_secret`, any `password`); a field that is a credential as a whole (a webhook's `url_variables` and `custom_headers`, a chat integration's `webhook`); an address with a login in it (an `import_url` or a mirror's `url` with a user and password before the host); or a GraphQL argument, input field or variable with a credential's name. Setting a secret waits on connect filling a field from a `secret://` name as it sends; until then a person sets it in GitLab. Secure files and Terraform state hand over secrets whole, so neither function reads them.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No GitLab account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | GitLab no longer takes the token: it expired or was revoked | A person opens its `sign_in_url` |
| `ServiceUnavailable` | GitLab or connect could not be reached | Try again later |
| `ServiceRefused` | GitLab answered with an error, such as `404 Project Not Found` | Read its `reason` |
| `UnexpectedAnswer` | GitLab answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `AnswerTooLarge` | An answer other than a download or a log is larger than connect hands on (10 MB unless set otherwise) | For a list or a diff, ask for a smaller page; otherwise raise connect's `most_answer_megabytes` |
| `NotPossible` | Something only the person does to their own account | Tell the person where in GitLab |
| `NotOffered` | A capability this worker cannot serve yet, a download above connect's limit, or a GraphQL query that selects a credential; `reason` says why, `route` what serves it | Tell the person; follow the route, or select other fields |

`gitlab::api` and `gitlab::api::get` return GitLab's status and body as they are, a refusal included. A query string does not pass through their `path`, which refuses `?` and `#`: it goes in `query`. A REST path goes to GitLab byte for byte as it was given, while connect's span and failures record it as `/api/v4/<raw path>`; this worker's own wide event still names the path. It holds only a path's characters and `%XX` (write a space as `%20`, `[` and `]` as `%5B` and `%5D`), and a path that ends in `/`, holds `//`, has a `%` not followed by two hex digits (a bare `%` included), or has a `.` or `..` segment, encoded or not, is refused. These stay refused on purpose: connect matches a path to its endpoint to decide what to withhold, and GitLab, or a proxy in front of it, may merge an empty segment or read a stray `%` differently, so the request could reach an endpoint connect did not check.

## Permissions

Reads may be called by agents without approval. Everything that changes GitLab acts in the person's name where their colleagues see it and needs approval, as does `gitlab::api`, which can send anything, and the functions that refuse today. `gitlab::on-config-change` re-reads the settings, `gitlab::on-account-removed` deletes what is kept about a removed account, and the events' polls ask GitLab on the worker's own clock; agents may call none of them. See `iii-permissions.yaml`.

## Observability

Each invocation is one wide event in the engine's logs (`engine::logs::list` with the call's trace id), with the project, the merge request, pipeline or job, the account and GitLab's status on it; never a file's content, a comment's text or a variable's value. The worker also turns off the SDK's copying of every function's input and output into the engine's traces (`III_DISABLE_TRACE_PAYLOADS`), which here would be files, logs and comments; it sets this itself, whatever the environment says.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How GitLab is reached, where its API lives, and what connect withholds where |
| `src/graphql.ts` | Which fields a GraphQL query selects, read from the query |
| `src/contracts.ts`, `src/contracts/` | The contracts, by area |
| `src/repos.ts`, `src/mrs.ts`, `src/reviews.ts`, `src/issues.ts`, `src/ci.ts`, `src/search.ts` | The handlers; `reviews.ts` holds threads, approvals, comments and replies |
| `src/files.ts`, `src/inbox.ts` | Attachments, commits, branches and archives; to-dos, activity and variables |
| `src/planned.ts`, `src/contracts/planned.ts` | What cannot be done yet: functions that refuse with the planned route |
| `src/requests.ts` | Paths, pages, text or bytes, a job log made readable |
| `src/events.ts`, `src/pipeline-events.ts`, `src/event-poll.ts` | The events: what each reports, and whose a cursor is |
| `src/changed-since.ts`, `src/service-time.ts` | What changed in any GitLab list since the last look: paging, equal change times, GitLab's clock |
| `src/settings.ts` | The settings |
| `tests/` | The handlers against a stand-in for connect, at two GitLab addresses |
