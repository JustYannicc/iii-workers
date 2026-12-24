# gitlab

GitLab as functions on the engine, for gitlab.com and any GitLab a company runs itself: merge requests and their review, pipelines and jobs with their logs, issues, files and history, attachments, to-dos, CI/CD variables, search, any other read of GitLab's REST API and the everyday writes to it. It is shaped like iii's [`github`](https://github.com/iii-hq/workers/tree/main/github) worker (`mr` where it has `pr`, `pipeline` and `job` where it has `run`), holds no token, and sends every request through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect), which adds the account's.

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
| `gitlab::repo::commit` | Commit file changes without a clone, as the Web IDE does. Asks |
| `gitlab::repo::archive` | The repository at a ref, as one archive |
| `gitlab::branch::list` | Branches with their last commit |
| `gitlab::branch::create`, `gitlab::branch::delete` | Make one; delete one for good, answering the commit it ended at. Both ask |
| `gitlab::commit::list`, `gitlab::commit::view` | History; one commit with its diff and any per-file `too_large` and `collapsed` flags |
| `gitlab::mr::list`, `gitlab::mr::view` | Merge requests by creation or update time; one with merge status, pipeline, approvals and `changes_count` when available (always text, ending in `+` if capped) |
| `gitlab::mr::diff`, `gitlab::mr::discussions` | Its changes, a page of files at a time, with any per-file `too_large` and `collapsed` flags; its comments and review threads |
| `gitlab::mr::commits` | Its commits, a page at a time. Each has a `committed_date`. If GitLab omits it or leaves it blank, the worker uses `created_at`. If both are missing or blank, the page fails with `UnexpectedAnswer`. |
| `gitlab::mr::create`, `gitlab::mr::edit`, `gitlab::mr::merge` | Open; change, close or reopen; merge now or once the pipeline passes. All ask |
| `gitlab::mr::approve` | Approve, or take the approval back. Asks |
| `gitlab::mr::comment`, `gitlab::mr::reply` | Comment, on a line of the diff (`line` added, `old_line` removed, both unchanged) or in general; answer or resolve a thread. Both ask |
| `gitlab::issue::list`, `gitlab::issue::view`, `gitlab::issue::notes` | Issues by creation or update time; one issue; its comments |
| `gitlab::issue::create`, `gitlab::issue::edit`, `gitlab::issue::close`, `gitlab::issue::comment` | Open, change, close (with a comment) and comment. All ask |
| `gitlab::upload::create` | Attach a file, as dropping it on an issue or comment does; returns the Markdown to put there. Asks |
| `gitlab::pipeline::list`, `gitlab::pipeline::view` | A project's or merge request's pipelines; one with all its jobs |
| `gitlab::pipeline::run`, `gitlab::pipeline::retry`, `gitlab::pipeline::cancel` | Start one on a ref with variables; retry its failed jobs; cancel it. All ask |
| `gitlab::job::view`, `gitlab::job::log` | A job; the end of its log without colours |
| `gitlab::job::artifact`, `gitlab::job::artifacts` | A file from a job's artifacts; all of them as one zip |
| `gitlab::job::retry`, `gitlab::job::cancel`, `gitlab::job::play` | Run again; cancel; start a manual job. All ask |
| `gitlab::release::list`, `gitlab::release::view` | Releases and their notes |
| `gitlab::search::code`, `gitlab::search::issues`, `gitlab::search::mrs`, `gitlab::search::repos`, `gitlab::search::commits` | Search across GitLab, a group or a project; across a group or GitLab, code and commits need the instance's advanced search |
| `gitlab::todo::list`, `gitlab::todo::done` | The account's to-do list (review requests, mentions, assignments, failed pipelines); mark one done, which runs without asking |
| `gitlab::event::list` | Activity: the account's, or a project's |
| `gitlab::variable::list` | CI/CD variables: names and flags, never values |
| `gitlab::variable::set`, `gitlab::variable::delete` | Set one that is not a secret (an existing masked or hidden one refuses); delete one for good, the one for all environments unless `environment_scope` is given. Both ask |
| `gitlab::api::get` | Any REST read the functions above do not cover |
| `gitlab::api` | One REST write from the list below, such as a wiki page, a label or a release. Asks; any other refuses |

### What asks first

GitLab is where a team works, so a change that gives anybody a notice, shows them something new or takes something away runs only after the person approved exactly that call ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)). Without an approval-gate that keeps receipts they all refuse with `NeedsPersonApproval`. `gitlab::repo::commit` needs more than that, whatever its size: [the person has to be shown the whole call](#a-commit-of-many-files).

| Function | Why it asks |
| --- | --- |
| Issues and merge requests: opening, editing, commenting, closing, approving, merging | GitLab mails those who follow them |
| `gitlab::pipeline::run`, `gitlab::pipeline::retry`, `gitlab::job::retry`, `gitlab::job::play` | What starts can deploy or message somebody, and may use CI minutes somebody pays for |
| `gitlab::pipeline::cancel`, `gitlab::job::cancel` | It can stop somebody's deploy halfway |
| `gitlab::repo::commit`, `gitlab::branch::create`, `gitlab::branch::delete` | A push can start a pipeline. The worker cannot tell when none starts: Auto DevOps and execution policies need no `.gitlab-ci.yml`, and a policy overrules `[skip ci]`. Deleting a branch also closes its merge requests |
| `gitlab::upload::create` | Others can open the file: in a public project anyone with its address, else everyone who sees the project, whatever issue it hangs on |
| `gitlab::variable::set`, `gitlab::variable::delete` | Everybody's next pipelines change, and a value replaced or deleted is gone |

The person reads one line of at most 256 characters. A number says nothing to them, so a call names what it is about, and nothing is changed when GitLab has it otherwise (`NotWhatWasApproved`):

- `project` is a full path; a number is refused.
- A branch goes by its plain name, since GitLab reads `refs/heads/main` as `main`: the long form is refused in every change. Only a pipeline schedule takes it, for a branch that shares its name with a tag, and its line then says `main`.
- `title_now` for an issue or merge request, `into` for a merge, `name` and `ref` for a job, `ref` for a pipeline, `thread_author` and `thread_starts_with` for a reply.
- People go by username (`assignees`, `reviewers`) and a milestone by title.
- `can_open` for an upload, `replaces` for a variable (whether it exists already), and `remove_source_branch` for a merge: `false` fails when the merge request itself is set to delete its branch, or does not say.
- `now` for `gitlab::api`: what each number in its path stands for.

The line names every field a call sends, with its value, what GitLab takes for one that is left out where that matters (a new issue all can read, a new variable for every branch, an active schedule), and everything it takes away. A long text is cut where that shows; people, projects, labels, addresses, files and accounts never are, and a branch only as said below. A call naming more than fits is refused, except [a commit](#a-commit-of-many-files). What GitLab does along with a change is said too: a push (a commit, a new branch, a merge, a rebase) makes it look again at every merge set to wait that goes into that branch, and cancels one from it; a new title or a finished pipeline can let a set merge go, a cancelled job or pipeline can do that too or let a later stage start, a deployment among them, closing a merge request stops its environments, and a merge that deletes its branch gives up to four merge requests that were to go into it its own target ("retargets") and cancels the merges set to go into it. Whether a merge squashes is decided by the project, a rule of the target branch and the merge request together. GitLab passes over `squash: false` when they squash anyway, so such a merge is refused with `squashes_otherwise`. It also passes over `true` where one of them forbids it: refused where the project never squashes, but GitLab's API does not tell a target branch's own rule, so the line says "squashed unless a rule forbids it", as for a merge request that is opened. Without `squash` it says "may squash". Whether a merge request being opened keeps its branch is always said and always sent, whatever the project's setting; an issue opened without a description gets the project's default template, if it has one, with the people it mentions and the commands in it. A label that does not exist yet is made by putting it on something, and the line says so. Mentions and `closes #4` are read from the title, the description and the comment, and said also when the text itself is cut. A field a function does not take is refused by name.

Names and issues are looked for in the first 10,000 characters of a call's texts; of a longer one the line says that it may tell or close more.

Where that has no room, the line says it in fewer words, still plain ones. It leaves out nothing a call sets off and nobody it reaches, since that is not in the call and nobody could see that it is missing. It names the merge request a merge is about as `team/engine!12`, and says a folder several files of a commit share once, whole (`in src/engine: update start.ts, stop.ts`). Where that has no room either, it uses the fewest small words: `Ends branch, issues, envs, moves/cancels MRs` for what a merge takes along, `label followers, former` for whom a change tells. Each means what its capitals mean in the table below. For long names or many fields it says the rest in capitals, with a commit as `@` and its first seven characters, an issue as `team/engine#3`, and a merge request being opened as `team/engine: fix to main`. One `MAY` stands for all that follow it: `MAY MERGE, DEPLOY, PAID CI`. Then a branch may lose its middle (`feature/PLAT-1…start-faster`), only where the call's own number settles which one it is and GitLab is asked again before anything changes: the branch a merge request merges into, and the one a pipeline or a job runs on. A new target, a branch committed to and a merge request's branches when it is opened stay whole.

At the very end a commit leaves out how its files begin, then its message, and says `More: open the whole call`. What still does not fit is refused, or, for a commit, said by its numbers.

| In a short line | Means |
| --- | --- |
| `MAY DEPLOY`, `PAID CI` | A pipeline may start. It can deploy or message somebody, and use CI minutes somebody pays for |
| `STOP CI` | A new pipeline of a branch may cancel what older ones still have to do |
| `NO CI UNLESS FORCED` | No pipeline starts, unless a policy of the group forces one |
| `MAY MERGE` | A merge set to wait for a pipeline, an approval or a thread may go by itself |
| `FORK GETS SECRETS` | A pipeline runs the merge request's code with the project's secrets, a fork's code too |
| `MERGE DELETES BRANCH`, `KEEPS BRANCH` | What a merge does with the branch it comes from; for one being opened, once it is merged |
| `HALTS A DEPLOY` | A deploy the job or pipeline is doing may stop halfway |
| `GONE FOR GOOD`, `GONE FOR GOOD WITH FILES`, `JOBS+LOGS+ARTIFACTS GONE FOR GOOD` | Nobody gets it back |
| `INSTALLS FAIL OR GET A PUBLIC ONE OF THAT NAME` | What installs a deleted package finds none, or one of a public registry where GitLab passes such requests on |
| `RUNS ITS STOP JOBS`, `NO STOP JOBS`, `THINGS STAY UP`, `MAY DELETE CLUSTER RESOURCES` | What stopping an environment does; with `force` what the jobs would take down stays up |
| `RUNS ITSELF AS OWNER` | While it is active, a pipeline schedule starts pipelines by itself, as whoever owns it |
| `NOT CONFIDENTIAL` | All who see the project read the issue |
| `FOR EVERY BRANCH`, `PROTECTED BRANCHES ONLY` | Which branches' pipelines get a CI/CD variable |
| `EXPANDS $`, `KEEPS $`, `SHOWN IN LOGS` | What becomes of a `$` in its value, and that job logs show it |
| `REPLACES A VALUE FOR GOOD`, `ALL NEXT PIPELINES USE IT` | What setting it does to the old value and to everybody's pipelines |
| `MAY REPLACE "workflow::" LABELS` | On a paid plan a label `workflow::done` takes the place of any other of that beginning |
| `PAID PLANS KEEP ONE "workflow::" LABEL` | Of two such labels in one call a paid plan keeps one |
| `FREE KEEPS FIRST` | Of several assignees, or several reviewers, GitLab Free keeps only the first |
| `(NEW?)` | A label that does not exist yet is made |
| `THEY CAN READ IT` | Who is assigned to a confidential issue can read it, member of the project or not |
| `MAILS BEFORE DUE` | GitLab mails everybody who takes part in an open issue the day before it is due |
| `NO DRAFT NOW`, `CAN MERGE`, `A DRAFT THEN`, `CANNOT MERGE`, `MAKES ITS MRS DRAFTS` | A draft cannot merge. A title makes one or ends it, and a commit whose message begins with `Draft:` or `fixup!` makes the merge requests from its branch drafts |
| `ALL NEXT PIPELINES TAKE ANOTHER OF THAT NAME`, `OR NONE` | Without this variable a job gets one of the same name for all environments, the group's, the instance's or that of `.gitlab-ci.yml` |
| `NO SQUASH` | Its commits stay as they are |
| `MAY CLOSE ISSUES`, `MAY TELL PEOPLE`, `MAYBE OTHERS` | A text longer than is searched may close issues, or name people |
| `SQUASH?`, `SQUASH ON?`, `SQUASH OFF?` | The project, the target branch or the merge request decides whether the commits become one; on or off unless a rule says otherwise |
| `RETARGETS+CANCELS OTHER MRS`, `MOVES+CANCELS MRS` | Up to four open merge requests that were to go into the deleted branch get the merge's own target, and merges set to go into it are cancelled |
| `ENDS BRANCH+ISSUES+ENVS`, `ENDS ISSUES+ENVS` | The branch is deleted, the issues the merge request closes are closed, and the environments of its branch stop; without `BRANCH` it is kept |
| `STOPS ENVS` | The environments of its branch stop |
| `CANCELS SET MERGE` | A merge set to wait no longer happens by itself |
| `UNDOES SET MERGE+APPROVALS` | The same, and approvals go where the project takes them back after a change |
| `MAY MERGE/CANCEL`, `UNAPPROVE`, `STOP CI`, `TELL MRS` | After a commit: a set merge into the branch may go. One from it is cancelled, approvals go where the project takes them back, older pipelines of the branch may stop, and GitLab tells who takes part in its merge requests |
| `MAY MERGE/CANCEL OTHERS` | A merge pushes to its target, so other set merges into that branch may go too, or be cancelled where the project only fast-forwards |
| `MAY ASK CODE OWNERS` | GitLab may make the Code Owners of what changes its reviewers: it is ready and has none |
| `REMOVES APPROVALS` | Reopening takes back every approval |
| `REWRITES BRANCH`, `MAY UNDO REVIEWS` | A rebase replaces the branch's commits, and reviews may have to be given again |
| `LEAVES ANY MERGE TRAIN`, `ITS PIPELINE STOPS`, `THOSE BEHIND RESTART` | If it is in one: its pipeline there is cancelled, and those behind it start new ones |
| `MRS FROM IT CLOSE, MRS INTO IT LOSE TARGET` | What deleting a branch does to its merge requests |
| `STOPS IT+THOSE IT STARTED` | A pipeline that is deleted while it runs: it and the pipelines it started are cancelled |
| `ITS THREAD FREES THE MERGE` | An open thread the comment began no longer holds up the merge |
| `ALL WHO SEE ITS PAGES SEE IT`, `LOAD ITS IMAGE` | A badge is on the project's page, a group's on every project in it |
| `AND LATER PUSHES`, `+LATER PUSHES` | Commits pushed after the approval are merged or approved too: no `sha` was given |
| `after CI` | Once the pipeline passes |
| `ADDS ANY TEMPLATE`, `MAY TELL PEOPLE`, `RUN COMMANDS` | The issue has no description, so GitLab takes the project's default template, if there is one |
| `TELLS FOLLOWERS`, `WATCHERS`, `LABEL'S`, `FORMER`, `MRS` | Whom GitLab tells: who follows the thing, who watches the project, who follows a label put on it, who was assigned or asked before, and, of a merge, who takes part in a merge request from its target. Who is assigned or asked now is told too |
| `MAY CLOSE #4`, `TELLS @ada` | Which issues the text may close once merged, and whom it mentions. GitLab from 19.8 passes over "doesn't fix #4", an older one closes it |

GitLab tells whoever follows a thing of every change of an issue or a merge request, and a push whoever takes part in a merge request from that branch. A merge pushes to its target, so those in a merge request from that target hear of it too: `Tells followers, MRs`.

An edit answers with `before`, the thing as it was just before the change, and so does a CI/CD variable set or deleted, without its value; a deleted branch answers with the commit it ended at.

**Commands in a text.** GitLab carries out a line such as `/merge` in a comment or a description, through its API too, so a text with one is refused, naming the function that does it. A command is a slash in the first column, one word, then a blank or the line's end: `/usr/bin/env` passes, and so does one in a fenced block of code, after `> ` or after a blank. HTML, inline code over several lines and a quote's later lines are refused, though GitLab may skip them. A commit message is not a text GitLab runs commands from. `Closes #4` in one, or in a merge request's description, may close that issue once it is on the default branch, and the line says so.

### A commit of many files

A commit can hold more files than a line has room for. The person then reads how many of each there are, what is lost first, and that there is more to read:

> 40 files changed. Commit "Tidy up" to "main" of team/engine. May merge, cancel set merges, undo approvals, deploy, use paid CI, stop old CI, tell its MRs. More: open the whole call. As default account

- **Every commit, one of a single file too, runs only when the person was shown the whole call,** with every path and all that goes into the files. That takes an approval-gate that signs its answers and says so, a place that shows calls whole, such as Inbox's [decision page](https://github.com/JustYannicc/iii-workers/tree/main/workers/inbox#deciding-a-held-call), and the gate's [receipt key](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval#signed-receipts) in this worker. A commit allowed anywhere else, or in a worker without the key, is refused with `not_shown_in_full`. Without such a gate the reason is `no_gate` or `gate_without_receipts`, and `receipt_unsigned` for an answer it did not sign.
- **A commit of more than 95,000 characters is refused, and nothing changes.** The gate may still ask, and the line then says that it will be refused, and why. Inbox shows at most 100,000 characters of a call and offers no way to allow a longer one. Paths and contents count, and the names of the fields, about 28 characters for each file. Split such a commit, or push it with git.
- **What looks like a credential takes the way to allow it away too,** and ordinary code can look like one: `const token = createToken(user);` or `password: Schema.String,`. Push such a file with git.
- **The numbers count files deleted, moved, moved and rewritten, changed, and new ones, in that order,** each file once in each: `20 files deleted, 20 changed, 3 new`. Names follow where there is room. What goes into a file is in the whole call alone, and the line never says that it named it.
- **Everything the push may do, the project, the branch, the one it is made from, whom the message tells and what it may close stand in every line.** Where room is short only the message goes from it.
- **A commit whose project and branch have no room beside the numbers is refused.** Both together may have about 115 characters when the commit does one thing to its files, 85 when it deletes, moves, changes and adds some, and 60 when it also rewrites files it moves. A new branch has 18 more, less the name of the one it starts from beyond four characters. Make fewer kinds of change in one commit, or give the branch a shorter name.
- **A deleted file stays in the history of the branch,** so the line does not say that it is gone for good.

### Writes no function covers

`gitlab::api` sends one REST write, if it is in this list: the ones whose effect is known, so the person can be told it. Bold fields are needed; a field not named here is refused by name.

| GitLab's page | Under | Writes and the fields each takes |
| --- | --- | --- |
| [wikis](https://docs.gitlab.com/api/wikis/) | projects, groups | `POST /wikis` (**content**, format, **title**)<br>`PUT /wikis/{slug}` (content, **format**, title)<br>`DELETE /wikis/{slug}` |
| [labels](https://docs.gitlab.com/api/labels/) | projects, groups | `POST /labels` (**color**, description, **name**)<br>`PUT /labels/{label}` (color, description, new_name)<br>`DELETE /labels/{label}`<br>`POST /labels/{label}/subscribe`<br>`POST /labels/{label}/unsubscribe` |
| [milestones](https://docs.gitlab.com/api/milestones/) | projects, groups | `POST /milestones` (description, due_date, start_date, **title**)<br>`PUT /milestones/{milestone_id}` (description, due_date, start_date, state_event, title)<br>`DELETE /milestones/{milestone_id}` |
| [boards](https://docs.gitlab.com/api/boards/) | projects, groups | `POST /boards` (**name**)<br>`PUT /boards/{board_id}` (hide_backlog_list, hide_closed_list, name)<br>`DELETE /boards/{board_id}` |
| [project badges](https://docs.gitlab.com/api/project_badges/) | projects, groups | `POST /badges` (**image_url**, **link_url**, name)<br>`PUT /badges/{badge_id}` (image_url, link_url, name)<br>`DELETE /badges/{badge_id}` |
| [releases](https://docs.gitlab.com/api/releases/) | projects | `POST /releases` (description, milestones, name, released_at, ref, tag_message, **tag_name**)<br>`PUT /releases/{tag}` (description, milestones, name, released_at)<br>`DELETE /releases/{tag}` |
| [releases links](https://docs.gitlab.com/api/releases/links/) | projects | `POST /releases/{tag}/assets/links` (link_type, **name**, **url**)<br>`DELETE /releases/{tag}/assets/links/{link_id}` |
| [tags](https://docs.gitlab.com/api/tags/) | projects | `POST /repository/tags` (message, **ref**, **tag_name**)<br>`DELETE /repository/tags/{tag}` |
| [project snippets](https://docs.gitlab.com/api/project_snippets/) | projects | `POST /snippets` (**content**, description, **file_name**, **title**, **visibility**)<br>`PUT /snippets/{snippet_id}` (content, description, file_name, title, visibility)<br>`DELETE /snippets/{snippet_id}` |
| [environments](https://docs.gitlab.com/api/environments/) | projects | `POST /environments` (description, external_url, **name**)<br>`PUT /environments/{environment_id}` (description, external_url)<br>`DELETE /environments/{environment_id}`<br>`POST /environments/{environment_id}/stop` (force) |
| [packages](https://docs.gitlab.com/api/packages/) | projects | `DELETE /packages/{package_id}` |
| [pipeline schedules](https://docs.gitlab.com/api/pipeline_schedules/) | projects | `POST /pipeline_schedules` (active, **cron**, cron_timezone, **description**, **ref**)<br>`PUT /pipeline_schedules/{schedule_id}` (active, cron, cron_timezone, description, ref)<br>`DELETE /pipeline_schedules/{schedule_id}`<br>`POST /pipeline_schedules/{schedule_id}/play` |
| [pipelines](https://docs.gitlab.com/api/pipelines/) | projects | `PUT /pipelines/{pipeline_id}/metadata` (**name**)<br>`DELETE /pipelines/{pipeline_id}` |
| [jobs](https://docs.gitlab.com/api/jobs/) | projects | `POST /jobs/{job_id}/erase` |
| [job artifacts](https://docs.gitlab.com/api/job_artifacts/) | projects | `DELETE /jobs/{job_id}/artifacts`<br>`POST /jobs/{job_id}/artifacts/keep` |
| [feature flags](https://docs.gitlab.com/api/feature_flags/) | projects | `PUT /feature_flags/{flag}` (active, description)<br>`DELETE /feature_flags/{flag}` |
| [project starring](https://docs.gitlab.com/api/project_starring/) | projects | `POST /star`<br>`POST /unstar` |
| [issues](https://docs.gitlab.com/api/issues/) | projects | `DELETE /issues/{iid}`<br>`POST /issues/{iid}/subscribe`<br>`POST /issues/{iid}/unsubscribe`<br>`POST /issues/{iid}/todo`<br>`POST /issues/{iid}/time_estimate` (**duration**)<br>`POST /issues/{iid}/reset_time_estimate`<br>`POST /issues/{iid}/add_spent_time` (**duration**)<br>`POST /issues/{iid}/reset_spent_time`<br>`PUT /issues/{iid}` (discussion_locked, weight) |
| [emoji reactions](https://docs.gitlab.com/api/emoji_reactions/) | projects | `POST /issues/{iid}/award_emoji` (**name**)<br>`DELETE /issues/{iid}/award_emoji/{award_id}`<br>`POST /merge_requests/{iid}/award_emoji` (**name**)<br>`DELETE /merge_requests/{iid}/award_emoji/{award_id}` |
| [notes](https://docs.gitlab.com/api/notes/) | projects | `PUT /issues/{iid}/notes/{note_id}` (**body**)<br>`DELETE /issues/{iid}/notes/{note_id}`<br>`PUT /merge_requests/{iid}/notes/{note_id}` (**body**)<br>`DELETE /merge_requests/{iid}/notes/{note_id}` |
| [merge requests](https://docs.gitlab.com/api/merge_requests/) | projects | `DELETE /merge_requests/{iid}`<br>`POST /merge_requests/{iid}/subscribe`<br>`POST /merge_requests/{iid}/unsubscribe`<br>`POST /merge_requests/{iid}/todo`<br>`POST /merge_requests/{iid}/time_estimate` (**duration**)<br>`POST /merge_requests/{iid}/reset_time_estimate`<br>`POST /merge_requests/{iid}/add_spent_time` (**duration**)<br>`POST /merge_requests/{iid}/reset_spent_time`<br>`PUT /merge_requests/{iid}` (allow_collaboration, discussion_locked, remove_source_branch, squash)<br>`PUT /merge_requests/{iid}/rebase` (skip_ci)<br>`POST /merge_requests/{iid}/cancel_merge_when_pipeline_succeeds`<br>`POST /merge_requests/{iid}/pipelines` |
| [issue links](https://docs.gitlab.com/api/issue_links/) | projects | `POST /issues/{iid}/links` (link_type, **target_issue_iid**, **target_project_id**)<br>`DELETE /issues/{iid}/links/{link_id}` |
| [draft notes](https://docs.gitlab.com/api/draft_notes/) | projects | `POST /merge_requests/{iid}/draft_notes` (**note**)<br>`PUT /merge_requests/{iid}/draft_notes/{draft_id}` (**note**)<br>`DELETE /merge_requests/{iid}/draft_notes/{draft_id}`<br>`PUT /merge_requests/{iid}/draft_notes/{draft_id}/publish` |

```sh
iii call gitlab::api account=work method=PUT path=/api/v4/projects/team%2Fengine/milestones/7 \
  now='{"milestone":"Q3"}' body='{"due_date":"2027-03-31"}'
```

- A project or group is named in the path by its full path (`team%2Fengine`), a label by its name; never by number.
- A name in the path is read first, and GitLab has to call it exactly that: it finds a wiki page in any capitals, and takes a label's name that begins with digits for a number. A project's path changes only the project's own labels; one of its group's is changed under the group.
- `cancel_merge_when_pipeline_succeeds` is GitLab's older endpoint, kept because it works on every version; `cancel_auto_merge` came with 19.5.
- Every other number in the path is named in `now` by what GitLab calls it at the moment. A call without it is told which names to give. GitLab is asked before anything changes, and another name, or no answer, changes nothing.
- A PUT or DELETE answers with `before`: what GitLab had at that path. A snippet's `before` is its description, not its content.

Everything else refuses, whatever the person says, and is done in GitLab: who may do what, transfers and shares, tokens and keys, webhooks, integrations, mirrors and imports, a project's or group's own settings and variables, making, archiving or deleting a project, and the whole instance. So do fields that do more than a line can say: an issue's type, an environment's tier, archiving a label. As with any change in GitLab, a project's webhooks and integrations hear of these writes.

What another function here does refuses with that function's name; `repository/commits` and `repository/files` are `gitlab::repo::commit`.

GraphQL is not offered.

**What cannot be done yet.** Each is a function that fails with `NotOffered`, naming why and the route planned, and sends nothing:

| Function | Why not yet | Planned route |
| --- | --- | --- |
| `gitlab::project::watch` | GitLab sends events by webhook, and the engine has no address on the internet | iii's `tunnel` worker publishing one route for GitLab's webhooks; `gitlab::todo::list` and `gitlab::event::list` meanwhile |
| `gitlab::job::terminal` | A job's terminal is a WebSocket session, connect carries one request and its answer, and a command in it does whatever the job may, with its secrets | None for an agent: a person opens the terminal in GitLab |
| `gitlab::token::create` | GitLab shows a new token once, and connect blanks it rather than keeping it | connect writing that field to the secret store and answering with its `secret://` name |
| `gitlab::variable::set` with `masked` | A secret never passes through a function | connect filling a body field from a `secret://` name as it sends |
| `gitlab::job::log`, `gitlab::job::artifact`, `gitlab::job::artifacts`, `gitlab::repo::archive` above 10 MB | Larger than connect hands on | raise connect's `most_answer_megabytes`; a `Range` header per call for logs |

**What no route will do for an agent.** These fail with `NotPossible`, saying why: they hand over or change the account itself, which only the person does, on GitLab's own pages.

| Function | What a person does there |
| --- | --- |
| `gitlab::user::password` | Changes the password |
| `gitlab::user::two-factor` | Turns two-factor sign-in on or off, shows recovery codes |
| `gitlab::user::sign-in` | Signs in, links or unlinks a single sign-on identity; connecting the account here is done on connect's page |

## What never comes back

Connect withholds GitLab's credentials from its answers, each field only on the endpoints that carry it, so a field that only shares a name comes back as it is (a DORA metric's `value`, a custom attribute's `value`, a `token` key inside a file):

| Field | Withheld on |
| --- | --- |
| `value` | CI/CD variables: a project's, a group's, the instance's, a pipeline's and a pipeline schedule's |
| `token` | Trigger, deploy, project, group, personal, impersonation and service account tokens, made or rotated; a group's token inventory; cluster agent tokens; runners; the feature flags client |
| `secret` | OAuth applications, the instance's and a group's |
| `token`, `password`, `api_key`, `api_token` | A project's and a group's integrations |
| The instance's keys and secrets (`akismet_api_key`, `slack_app_secret`, `elasticsearch_password` and others) | The instance's settings, which an admin reads |
| `access_token`, `runners_token`, `runners_registration_token`, `invite_token` | Every answer |

Two values that are not secrets come back withheld, because their answers carry secrets under the same name: every CI/CD variable's value, masked or not (a `/variables` answer does not say which are secrets; `gitlab::variable::list` gives names and flags), and a pipeline schedule's inputs' values, which share their answer with its variables'.

A path spelled so connect would not match it to its endpoint (`variables.json`, `admin%2Fci%2Fvariables`) is refused before it is sent.

**Nothing sends a credential either.** No write in the list above takes one, and `gitlab::api::get` refuses one in its `query`. Setting a secret waits on connect filling a field from a `secret://` name as it sends; until then a person sets it in GitLab. Secure files, Terraform state and the support PIN hand over secrets whole, so no function reads them.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No GitLab account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | GitLab no longer takes the token: it expired or was revoked | A person opens its `sign_in_url` |
| `ServiceUnavailable` | GitLab or connect could not be reached | Try again later |
| `ServiceRefused` | GitLab answered with an error, such as `404 Project Not Found` | Read its `reason` |
| `UnexpectedAnswer` | GitLab answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `AnswerTooLarge` | An answer other than a download or a log is larger than connect hands on (10 MB unless set otherwise) | For a list or a diff, ask for a smaller page; otherwise raise connect's `most_answer_megabytes` |
| `NeedsPersonApproval` | The person has not approved exactly this call | Ask them; `reason` says what is missing |
| `NotWhatWasApproved` | GitLab has the thing under another name, on another branch or open to others than the call says; nothing was changed | Read it again and ask with what it says now |
| `CallFailed` with `invalid_input` | A call no approval helps: a command in a text, a project by number, a field the function does not take, a write `gitlab::api` does not know | Its message says what to do instead |
| `NotPossible` | Something only the person does to their own account | Tell the person where in GitLab |
| `NotOffered` | A capability this worker cannot serve yet, a download above connect's limit, or a read that would reach or carry a credential; `reason` says why, `route` what serves it | Tell the person; follow the route |

`gitlab::api` and `gitlab::api::get` return GitLab's status and body, a refusal included. Their `path` is taken in one form only: `/api/v4/`, then each part exactly as `encodeURIComponent` gives it (`team%2Fengine`, `a%20page`, `me%40work`). A letter encoded without need, an encoding in small letters, a line end, an empty part, a trailing `/`, `.` and `..` refuse, so what is checked, and what the person reads, is what GitLab gets. A query string goes in `query`, never behind `?`. Connect's span and failures record such a path as `/api/v4/<raw path>`, and this worker's wide event names no path at all.

## Permissions

Reads may be called by agents without approval, and so may `gitlab::todo::done`: only the person sees their to-dos, and GitLab's Undo brings one back. Every other change asks the person first (above). `gitlab::job::terminal` and the three functions about the account's own sign-in are marked `onBehalf: "administers"`: no agent reaches them, whatever a person allowed. `gitlab::on-config-change` re-reads the settings; agents may not call it. See `iii-permissions.yaml`.

## Observability

Each invocation is one wide event in the engine's logs (`engine::logs::list` with the call's trace id), with the project's path, the number of the merge request, issue, pipeline or job, the account and GitLab's status on it, and for `gitlab::api` the method and the entry of its list; never a title, a text, a branch, a file's path or content, what was searched for, or a variable's name or value. The worker also turns off the SDK's copying of every function's input and output into the engine's traces (`III_DISABLE_TRACE_PAYLOADS`), which here would be files, logs and comments; it sets this itself, whatever the environment says.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How GitLab is reached, where its API lives, and what connect withholds where |
| `src/contracts.ts`, `src/contracts/` | The contracts, by area; `*-changes.ts` hold those that ask, each with the line the person reads |
| `src/repos.ts`, `src/mrs.ts`, `src/issues.ts`, `src/ci.ts`, `src/search.ts`, `src/files.ts`, `src/inbox.ts` | The handlers that read, and `gitlab::todo::done` |
| `src/*-changes.ts`, `src/held.ts` | The handlers that ask, and the check that a thing is still what the person read |
| `src/api.ts`, `src/api-table.ts`, `src/api-writes.ts` | The rest of GitLab's API: its handlers, the writes it takes, and how one is checked and read |
| `src/paths.ts`, `src/credentials.ts`, `src/tokens.ts` | The one form of a path; which reads would reach or carry a credential; tokens inside a text |
| `src/texts.ts`, `src/words.ts`, `src/said.ts`, `src/describing.ts` | What GitLab reads out of a text, and the lines |
| `src/planned.ts`, `src/contracts/planned.ts`, `src/contracts/impossible.ts` | What cannot be done: functions that refuse |
| `src/requests.ts` | Paths, pages, text or bytes, a job log made readable |
| `src/settings.ts` | The settings |
| `tests/` | The handlers against a stand-in for connect, at two GitLab addresses |
