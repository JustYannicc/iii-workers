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
| `console_changes` | `off` | What a click on the pages of iii's console changes on GitLab [without asking for an approval](#a-click-in-the-console): `off` nothing, `small` a new comment or an answer in a thread, labels, assignees and reviewers, `all` everything the page offers. Whoever may call `configuration::set` can change it |
| `perPage` | `20` | How many items a page of a list holds when the caller does not say |
| `logLines` | `200` | How many of the last lines of a job's log `gitlab::job::log` returns when the caller does not say |
| `pollSeconds` | `60` | Seconds between two looks at an account while something observes its [events](#events) (30 to 3600) |
| `eventAccounts` | empty | The accounts that are looked at, by their names on the Connections page; empty for every connected GitLab account. When it cannot be read, none is, and the log says so |
| `dueLimit` | `1000` | Changes that may wait to go out before a look is held |
| `eventAttempts` | `5` | Tries at a change whose delivery may have landed, before it is passed over |
| `watchSeconds` | `60` | How long the worker waits between two looks at a merge request, issue or pipeline a chat watches (30 to 3600). A look is one request, and one more when a merge request or an issue changed; gitlab.com allows an account 2,000 a minute |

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

Every function but `gitlab::linked-items::read` and `gitlab::linked-items::find` takes `account`, the name of a connected GitLab account, and uses the default account without it. Projects and groups are named by full path (`group/subgroup/project`) or numeric id; merge requests and issues by their number in the project (`!12` is `iid: 12`).

A list takes `page` and `per_page`. Pass a numeric `next_page` back as `page`. Keep `per_page`, filters and ordering the same throughout the read. Merge request and issue lists take `order_by` (`created_at` or `updated_at`) and `sort` (`asc` or `desc`), newest created first by default.

Stop at a null `next_page`. If a nonempty page repeats the previous page's IDs in the same order, stop before adding it and report the list as incomplete. Use stable keys such as file paths for entries without IDs. A server can ignore `page`. Each list call sees only its own page, so only the caller can compare it with the previous one. Older workers may omit `next_page`, in which case completeness is unknown.

A read's answer comes from the GitLab that was asked: a redirect is not followed, but for the one GitLab makes when a project was renamed or moved, to the same address with the project's number. A group or a user goes by its present path alone; GitLab answers 404 for an old one. `gitlab::api::get` follows any redirect within GitLab whose address it would also take from a caller. A change follows none, and says then that nobody can tell whether it was made; `gitlab::api` says of one within GitLab that nothing was sent on. A file is fetched from where GitLab keeps it, which can be another host.

The worker follows GitLab's `rel="next"` link first, then a nonempty `X-Next-Page` header. If neither names a page, the worker compares the item count with the requested size or the smaller size GitLab reports in `X-Per-Page`. In this case a full page gives the following page number, while a short or empty page gives null. Malformed paging information and a full page at the largest safe page number (9,007,199,254,740,991) fail with `UnexpectedAnswer`.

`gitlab::issue::notes` lists comments and system notes together, oldest first. Use `activity_filter: "only_activity"` for system notes or `"only_comments"` for comments. With `sort: "desc"`, the first page holds the newest notes and each page runs from newest to oldest. Reverse each page for chronological display and prepend older pages.

Merge request and commit diffs keep the Git file modes before and after the change (`a_mode` and `b_mode`) when GitLab supplies them. An empty `diff` can mean only the mode changed or a file was renamed. If the diff is empty and either `too_large` or `collapsed` is true, GitLab withheld the file's diff. This also applies to added, deleted and renamed files.

`gitlab::mr::diff` answers with `sha`, the head commit its changes belong to, and `version`, GitLab's id of that version of the diff. GitLab does not send them with the changes, so the worker looks at the newest version before and after reading, two small requests more. Both are missing when somebody pushed in between or a look failed: read the changes again. When two pages differ in either, start again at page 1.

A comment on a line belongs to one version of the diff. Give `gitlab::mr::comment` the `sha` and `version` of the diff the line was read in, and the comment is pinned to that version, also after a push. If GitLab no longer has that version, or answers 400 because it does not take the comment there, nothing is posted and `LineNotPlaced` says so with the head there is now. One head has several versions when the target branch changes. Then `sha` alone is enough for an added line, which has the same number in all of them; a removed or unchanged line is refused until `version` says which. Without both, the comment is pinned to the newest version, which after a push can be another line than the one that was read, and the line the person approves says so.

The answer says where the comment is. When there is a newer diff than the one that was read, GitLab looks for the line there. If it finds it, it moves the comment along: `placed` is true, `note.position` has the line's number now, and `sha` is the newest head instead of the one that was given. If not, it leaves the comment on the line in the older diff, and shows it as outdated: `placed` and `outdated` are both true. `placed` is false when the comment is on another line or file of the same diff, or on no line. It is posted all the same.

When GitLab fails while it takes a comment (500 and above), answers with a redirect, or no answer comes, the comment can be there or not. The worker looks at the 20 newest comments once, and the `reason` of `ServiceRefused` or `ServiceUnavailable` names one with the same text from the last five minutes, by whom and on which line, or says that there is none. It leaves open whether it is this comment: somebody else, or this account before, can have written the same, and after a push GitLab can have moved this one to another line or a renamed file. It never sends the comment again.

For a merge now or later, `without_agent_credits: true` removes recognized agent trailers and generated footers from merge and squash messages. GitLab supplies the default messages in one GraphQL read when needed. If the worker cannot read them for the same head, it stops before merging. It uses the merge request title if cleaning leaves no text. The answer includes `agent_credits_removed: true` only when the worker removed lines from a message it sent. This leaves authors and existing commits alone. False keeps the original messages. Left out: the person's own setting, where iii has one. If the harness cannot answer within five seconds or returns an invalid answer, the merge proceeds with the original messages. A fast-forward without squash and an already merged request skip the lookup.

`gitlab::mr::merge` and `gitlab::mr::approve` take `sha`, the head that was read, and refuse when it is no longer the head. It is optional, but without it whatever was pushed last goes in. An approval answers with the `sha` that was approved; without `sha` given that costs two small requests more, and it says nothing when somebody pushed meanwhile.

A merge also takes `checks`: what the checks say of the head that was read, as `gitlab::mr::view` answers it. It is `passed`, `running`, `none`, `unclear`, or `failed` with how many where GitLab says (`2 failed`), those other services report included and those that may fail left out. Only a pipeline of the head there is now counts, so `none` can stand where a commit before it had one, and only one of the merge request itself or of its branch: another branch on the same commit may have run less, so then it is `unclear`, as it is for a fork whose pipeline the merge request does not name yet; one of the merged result counts when its commit has that head as a parent. `unclear` stands for a pipeline that was cancelled or skipped or waits for a person, and for one GitLab does not show. The person reads it in the line, right after the commit. When the checks say something else by the time of the merge, nothing is merged and `NotWhatWasApproved` says `other_checks`, unless they passed: checks that passed meanwhile do not stop the merge. Counting the failed ones, or looking at a merged result's commit, costs one request more.

`may_rebase` says whether GitLab may put the commits onto the target before it merges them, which it does without a new pipeline where the target is ahead ([automatic rebase](https://docs.gitlab.com/user/project/merge_requests/methods/#automatic-rebase-before-merge)). `gitlab::mr::view` answers it. A merge gives it when it is true, the line then says "may rebase first", and one that says otherwise than the project fails with `may_rebase`. It is never so in a project that makes a merge commit of every merge. In others GitLab says it from 19.4 on; before, it counts as true.

`deploys_to` names the environments that are up in the project: production first, then by the tier GitLab has them in, and those of one folder as one (`review/*`). `ci_off` is true where CI/CD is off for the project. `gitlab::mr::view` answers both, and a merge takes them as they stand there. The person reads `deploy to "production" or others`: the first of them, and that a pipeline may go to another one too, also one that is not up. Where the line has no room for the name it says "deploy" alone, as it does where none is up or GitLab does not give all of them. With an empty `deploys_to` it says nothing of environments that stop, and with `ci_off` nothing of those or of CI, but still "deploy", since another service may deploy what is pushed. Of a merge set for later it says all of it, whatever holds now. When others are up by the time of the merge, or CI/CD is on or off otherwise, nothing is merged and `NotWhatWasApproved` says `other_deploys`.

A merge answers with the merge request, and with `merged`, which is true only when GitLab says it is merged. Otherwise `why_not` says what GitLab's answer tells: that it is merging right now, that it is set to merge by itself later, that it was not set to although that was asked, or the error GitLab names. An error can be from an earlier try when it is set to merge later. The answer's `sha` is the head of the source branch; the commit that lands on the target branch is another one after a squash or a merge commit.

GitLab refuses with a status alone, so the worker reads the merge request once more and puts what it finds in the `reason` of `ServiceRefused`: the new head, a conflict, a missing approval, a pipeline that still runs, no right to merge. That is how it stands at the second look, a moment after the refusal. The status, `code` and `retry_after` are those of the refusal. An approval of a head that is still the head can be refused too: the diff changed under it, as after a change of the target branch. The same `sha` then fails every time; the way on is to read the current diff, ask the person, and approve without `sha`.

`gitlab::pipeline::view` and `gitlab::commit::view` read up to ten pages of jobs or changed files. They request 100 items at a time and use the same paging rules, including when GitLab applies a smaller size. If a page may still remain after ten requests, `more_jobs` or `more_diffs` is true.

`gitlab::linked-items::read` and `gitlab::linked-items::find` have the names and shapes that iii's harness asks every such worker for, so merge requests and issues linked to a chat show how they stand. They take no `account`: the item's `host` picks the connected accounts on that GitLab, asked in turn from the default one on, and nothing about an item goes to another GitLab. `read` sends one query per project and leaves out what no account is shown; `unread` names what nobody knew while an account could not be asked or GitLab failed on it, so ask again later, and `refused` what nobody was asked about, with the reason and what to change. When no account got an answer, it fails. Both end after 20 seconds with what they have, since the harness waits 25. A job that failed or was cancelled and is allowed to fail counts as passed; skipped jobs, and manual ones nobody started, count nowhere. A pipeline with more than 100 jobs has no counts, nor has any on a GitLab before 15.2, or on one that finds the query with jobs too complex. A project that was renamed is only found by its new path. `find` takes `{ host, scope, branch }` and also gives the merge requests a fork opened into the project it is of. A project the account may not see is an error there, not a branch without merge requests.

| Function | Does |
| --- | --- |
| `gitlab::user::view` | Who the connected account is |
| `gitlab::repo::list`, `gitlab::repo::view` | The account's or a group's projects; one project |
| `gitlab::repo::tree`, `gitlab::repo::read` | Files and folders at a path; one file, as text or base64 |
| `gitlab::repo::compare` | The commits and diff between two refs |
| `gitlab::repo::commit` | Commit file changes without a clone, as the Web IDE does. [Runs in the person's own](#what-runs-in-the-persons-own-projects) |
| `gitlab::repo::archive` | The repository at a ref, as one archive |
| `gitlab::relay::open`, `gitlab::relay::close` | For the `ide` worker alone, once the person asked for that project: a port on this machine through which Git fetches it as the connected account. The token stays in Connect, which opens the port ([Git through a relay](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect)); this worker says which project it is as GitLab has it now, who sees it, and as whom it is fetched. A project on another GitLab than the account's is refused. Not for agents |
| `gitlab::branch::list` | Branches with their last commit |
| `gitlab::branch::create`, `gitlab::branch::delete` | Make one, which runs in the person's own; delete one for good, answering the commit it ended at, which asks |
| `gitlab::project::create` | Make a private, empty project in the person's own namespace. Runs without asking |
| `gitlab::project::create-in-group`, `gitlab::project::unarchive` | Make one in a group; bring an archived one back. Both ask |
| `gitlab::project::delete`, `gitlab::project::restore` | Mark one for deletion; bring it back while GitLab keeps it ([below](#deleting-a-project)). Both ask |
| `gitlab::project::change-address` | Change the last part of its address ([below](#a-new-address)). Asks |
| `gitlab::project::change-merging` | Change how it merges ([below](#how-a-project-merges)). Asks |
| `gitlab::project::change-features` | Change who can use its issues, code, wiki, CI/CD, website and other parts ([below](#who-can-use-what-in-a-project)). Asks |
| `gitlab::project::archive`, `gitlab::project::edit` | Put one away; change its name, description or topics ([below](#a-project-itself)). [Runs in the person's own](#what-runs-in-the-persons-own-projects) |
| `gitlab::branch::rules` | What protects a branch or a pattern: the project's own rule, and every other that matches some of the same branches |
| `gitlab::branch::protect` | Say who may push to a branch and merge into it ([below](#protected-branches)). [Runs in the person's own](#what-runs-in-the-persons-own-projects) |
| `gitlab::branch::change-protection`, `gitlab::branch::unprotect` | Change that; take it off. Both ask |
| `gitlab::commit::list`, `gitlab::commit::view` | History; one commit with its diff and any per-file `too_large` and `collapsed` flags |
| `gitlab::mr::list`, `gitlab::mr::view` | Merge requests by creation or update time; one with merge status, pipeline, what its checks say (`checks`), whether GitLab may rebase it first (`may_rebase`), what a merge may deploy to (`deploys_to`, `ci_off`), approvals and `changes_count` when available (always text, ending in `+` if capped) |
| `gitlab::mr::diff`, `gitlab::mr::discussions` | Its changes, a page of files at a time, with any per-file `too_large` and `collapsed` flags and the diff they belong to (`sha`, `version`); its comments and review threads |
| `gitlab::mr::commits` | Its commits, a page at a time. Each has a `committed_date`. If GitLab omits it or leaves it blank, the worker uses `created_at`. If both are missing or blank, the page fails with `UnexpectedAnswer`. |
| `gitlab::mr::create`, `gitlab::mr::edit`, `gitlab::mr::merge` | Open; change, close or reopen; merge now or once the pipeline passes, with `merged` saying whether it is. All run in the person's own; in a project with other people, merging asks |
| `gitlab::mr::review` | Up to 20 comments on lines, a text, and an approval or not, sent as one ([below](#a-review-sent-as-one)). Runs in the person's own |
| `gitlab::mr::rebase`, `gitlab::mr::stop-auto-merge` | Put its commits onto its target branch as that is now; stop one from merging by itself. Both run in the person's own |
| `gitlab::comment::edit`, `gitlab::comment::delete` | Change or delete a comment the account wrote on a merge request or an issue. Changing one runs in the person's own, deleting one always asks |
| `gitlab::mr::approve` | Approve, or take the approval back; says which head was approved (`sha`). Runs in the person's own |
| `gitlab::mr::comment`, `gitlab::mr::reply` | Comment, on a line of the diff that was read (`sha`, `version`; `line` added, `old_line` removed, both unchanged) or in general; answer or resolve a thread. Both run in the person's own |
| `gitlab::issue::list`, `gitlab::issue::view`, `gitlab::issue::notes` | Issues by creation or update time; one issue; its comments |
| `gitlab::issue::create`, `gitlab::issue::edit`, `gitlab::issue::close`, `gitlab::issue::comment` | Open, change, close (with a comment) and comment. All run in the person's own |
| `gitlab::file::download` | One file by its `kind`: from a package, an upload, an LFS file, an avatar, or one report of a job ([below](#downloading-a-file)) |
| `gitlab::export::download` | The finished export of a project or a group: the whole of it as one archive ([below](#an-export)) |
| `gitlab::linked-items::read` | How up to 50 merge requests and issues stand at once: title, state, check counts; `checks_unread` where a pipeline's jobs could not be counted |
| `gitlab::linked-items::find` | The merge requests of a branch, for what works on it to link to: 5 at most, and `more` when there may be others |
| `gitlab::upload::create` | Attach a file, as dropping it on an issue or comment does; returns the Markdown to put there. Asks |
| `gitlab::pipeline::list`, `gitlab::pipeline::view` | A project's or merge request's pipelines; one with all its jobs |
| `gitlab::pipeline::run`, `gitlab::pipeline::retry`, `gitlab::pipeline::cancel` | Start one on a ref with variables; retry its failed jobs; cancel it. All ask |
| `gitlab::job::view`, `gitlab::job::log` | A job; the end of its log without colours |
| `gitlab::job::artifact`, `gitlab::job::artifacts` | A file from a job's artifacts; all of them as one zip, both by the job's number |
| `gitlab::job::latest-artifacts` | The same of a branch's or tag's latest pipeline that passed, by the job's name: the file at `path`, or all as one zip without it ([below](#what-a-build-left-behind)) |
| `gitlab::job::retry`, `gitlab::job::cancel`, `gitlab::job::play` | Run again; cancel; start a manual job. All ask |
| The same names with `-any`, such as `gitlab::mr::create-any` | What each of those does, in any project, once the person approved it |
| `gitlab::release::list`, `gitlab::release::view` | Releases and their notes |
| `gitlab::search::code`, `gitlab::search::issues`, `gitlab::search::mrs`, `gitlab::search::repos`, `gitlab::search::commits` | Search across GitLab, a group or a project; across a group or GitLab, code and commits need the instance's advanced search |
| `gitlab::todo::list`, `gitlab::todo::done` | The account's to-do list (review requests, mentions, assignments, failed pipelines); mark one done, which runs without asking |
| `gitlab::event::list` | Activity: the account's, or a project's |
| `gitlab::member::list` | Who is in a project, through a group too, or whoever has a word in their name: username, full name, id and role |
| `gitlab::member::view` | One person in a project: their own role and when it ends, what a group gives them besides, and who can open the project |
| `gitlab::member::add`, `gitlab::member::update`, `gitlab::member::remove` | Let somebody into a project in a role; change the role or the day it ends; take them out ([below](#who-is-in-a-project)). All ask |
| `gitlab::invitation::create`, `gitlab::invitation::delete` | Invite one address to a project by mail; take the invitation back. Both ask |
| `gitlab::access-request::approve`, `gitlab::access-request::deny` | Let somebody in who asked for it, or turn them down. Both ask |
| `gitlab::variable::list` | CI/CD variables: names and flags, never values |
| `gitlab::variable::set`, `gitlab::variable::delete` | Set one that is not a secret (an existing masked or hidden one refuses); delete one for good, the one for all environments unless `environment_scope` is given. Both ask |
| `gitlab::mr::watch`, `gitlab::issue::watch`, `gitlab::pipeline::watch` | Follow one of them for this chat until it is done ([Events](#events)); each has `::unwatch`, which stops it, and `::watch-status`, which says how it stands |
| `gitlab::api::get` | Any REST read the functions above do not cover. A file whose bytes text cannot hold refuses with `NotOffered`, naming `gitlab::file::download`, unless GitLab calls it a text; so do [a pipeline's test report and what a security scan found](#reports-that-are-held-back); one GitLab keeps at another host with `ServiceRefused`, naming the same. That function gets [the kinds it takes](#downloading-a-file), `gitlab::export::download` [an export](#an-export), `gitlab::job::artifacts` [what a job left behind](#what-a-build-left-behind), and anything else, such as a package registry's index or the files of a relations export, a person opens in GitLab |
| `gitlab::api` | One REST write from the list below, such as a wiki page, a label or a release. Asks; any other refuses |

### A review sent as one

`gitlab::mr::review` writes each comment as one of GitLab's [draft notes](https://docs.gitlab.com/api/draft_notes/), which only the account sees, then publishes them, then approves if that was asked.

- **Where each comment goes is looked up first.** Its line is named in one object, `on`: `path`, `new_line` for an added line, `old_line` for a removed one, both for an unchanged one, `head_sha` and `version` of the diff it was read in, and `start_new_line` or `start_old_line` for the first of several. `gitlab::mr::comment` takes the same `on` in place of its own fields. When GitLab no longer has that diff, or it does not have an added or removed line, nothing is sent: `LineNotPlaced` names the comment.
- **What only GitLab can tell is left to it:** whether an unchanged line is there, which may stand outside the parts a diff shows, and any line of a file whose diff GitLab does not show, such as one that is too large. When it refuses such a comment, the drafts before it are taken back. For several lines, the first and the last have to stand in one part the diff shows, or nothing is sent.
- **After a push GitLab may move a comment** to the newest diff, or leave it on the older one. A review does not look where its comments ended up. When there is a newer diff already, `note` says so; `gitlab::mr::discussions` says where they stand.
- **With `approve`, `sha` has to be the head still,** or nothing is sent (`head_moved`).
- **Drafts the person has there are left alone,** those from GitLab's own page too. Only the drafts whose numbers GitLab gave this call are published or deleted. GitLab publishes the ones a call names from 19.7 on, and tells followers once. An older one would publish all there are, so there each goes out alone, followers hear of each, and `note` says so.
- **When a step fails, the failure says what is out.** Drafts of the call that did not go out are deleted; one GitLab did not delete is named. When GitLab does not say whether it kept a draft, the worker looks once at the account's drafts and names one with the same words, which it leaves there: the person can have begun it. So is one that is gone without this having published or deleted it: whoever submits a review in GitLab meanwhile publishes these drafts with their own.
- **It can take longer than a caller waits,** and goes on all the same. Twenty comments are some 25 requests one after the other, and some 45 before GitLab 19.7. After a timeout read `gitlab::mr::discussions` before sending it again, or everything is there twice.

### How a change ends

`gitlab::mr::rebase`, `gitlab::mr::stop-auto-merge`, `gitlab::comment::edit`, `gitlab::comment::delete`, `gitlab::mr::merge` and the edits of a merge request and an issue say `unchanged: true` when it was so already and nothing was sent. A review always sends something, so it says `false`; approving what the account has approved already GitLab refuses. All of them have `note` when there is something to tell the person.

Those two edits, a review, a rebase, a stopped merge and a changed or deleted comment can fail with `NotDone`, where a refusal would say too much or too little; its `code` tells what happened, and its message begins with it:

| `code` | Means |
| --- | --- |
| `changed` | The text says something else by now than `was`. Nothing was changed |
| `head_moved` | Somebody pushed since `sha` was read. Nothing was done |
| `offline` | GitLab did not answer the look before the change, or connect did not take the change. Nothing was sent |
| `half_done` | One part is done, or may be, and another is not, as the message says. Do not send all of it again |
| `timeout`, `unavailable` | GitLab was asked and did not answer in time, or failed. It may have happened: look first |

Any other failure of `gitlab::mr::review`, `gitlab::mr::rebase`, `gitlab::mr::stop-auto-merge`, `gitlab::comment::edit` and `gitlab::comment::delete` is a refusal, and nothing was changed. **Not so of the merge and the two edits:** they say an open end as every older function does, as `ServiceUnavailable`, `ServiceRefused` with a status of 500 and above, or `UnexpectedAnswer`. After one of those the change may have happened: look first.

- **After no answer, an error of GitLab's own or a redirect** the worker looks once before anybody sends it again, as it does for a new comment: whether the drafts of a review are drafts still, whether a changed comment says the new text, whether a deleted one is gone. When it is done, that is the answer; else the failure says what was there. It never sends anything twice.
- **What was so already** these functions say with `unchanged: true`, `gitlab::api` with GitLab's status 304.
- **Single people.** `add_assignees`, `remove_assignees`, `add_reviewers` and `remove_reviewers` leave everybody else where they are. GitLab takes whole lists only, so the worker reads the list right before it writes, and once more after: when it is not what was written, `note` says who is on it. Somebody added in the moment between that read and the write is still lost, which nobody can see from outside.
- **A description** goes only over the one in `was`, when that is given. GitLab from 19.7 on also refuses one that was changed in that last moment.
- **`draft`** changes the start of the title, by which alone GitLab knows a draft.
- **A rebase** runs in the background at GitLab. The worker waits some ten seconds until the merge request has another head or a new error; `rebasing: true` says that neither came yet, so it still runs or GitLab does not say what became of it. When GitLab is no longer at it and still shows the failure it showed before, `note` says that it has most likely failed again. GitLab takes no `sha` for a rebase, so what is pushed in the moment after the worker looked is rebased with it.
- **A merge** of one that is merged already answers `merged: true` and `unchanged: true`. `gitlab::mr::merge-any` says in `note` when it went in with another head than `sha`; `gitlab::mr::merge` refuses that with 409, and it may refuse a merged one for its other conditions too.
- **A merge taken back** is read again after, since GitLab answers alike whether or not it stopped anything. When it is still set to merge by itself and GitLab does not say `success`, that is a refusal.

### For a page of merge requests and issues

`gitlab::items::*` gives a page what it shows. No field is named for GitLab, so that a page can show the items of other services the same way. What GitLab does not have, or an old or free one does not know, is left out.

| Function | What it does | Requests to GitLab |
| --- | --- | --- |
| `gitlab::items::sources` | The connected accounts, each with its GitLab, and what a list of it can be asked for | none |
| `gitlab::items::list` | Merge requests or issues over every account and any projects, a page at a time | one for each account, however many projects; where a GitLab finds that too costly up to seven the first time and three from then on, and up to three times more where a part of it holds nothing that can be shown |
| `gitlab::items::read` | One of them whole: text, newest conversation, checks, approvals, ties, and in `can` what the account can do now | 5 for an issue; 9 to 12 for an open merge request, since how it would merge is read as `gitlab::mr::view` reads it. In a project of the person's own about 10 more, and about 20 more while it could be merged now: whether a change would run without asking is found out by what the change itself looks at; while its branch is behind the target, what a rebase looks at as well. An earlier part of the conversation is 1, and the item again when it was read more than five minutes ago or changed since |
| `gitlab::items::files`, `gitlab::items::file` | What a merge request changes, with the threads on the code; one whole file, before or after | 3 for the files, and one for each 40 conversations after the first; with them the item itself when nobody read it in the last five minutes; 1 to 3 for a file |
| `gitlab::items::choices` | People, labels or milestones to choose from | one for each project, then none for five minutes |
| `gitlab::items::change` | One change that `can` offered, on the person's click. Only iii's console may call it ([below](#a-click-in-the-console)) | what the function behind it takes |
| `gitlab::items::clicks` | What was changed from the console through it, the newest first, without what was written. Only iii's console may call it ([below](#a-click-in-the-console)) | none |

- What was read is kept in memory for everybody: five windows with the same list are one request. A list is read again after two minutes at the earliest, an item after 25 seconds, unless `fresh` is given or something changed. A page needs no timer of its own: [`gitlab::items::on-change`](#events) says when to read again.
- What could not be read is in `problems`, by account or project, beside what could; so is a part GitLab failed on within its answer. When GitLab does not answer, or says to wait, the last answer comes with `late`. What an account may no longer see is forgotten, and does not come back as an older answer.
- A list waits 20 seconds for its answers at most, however many GitLabs and accounts it asks, and so does an item. What comes beside it is waited for 8, the conversation 20, and is named in `unread`, the project in `problems`, when it does not come.
- A filter for a person together with `mine` leaves out those of the account's own lists that are about somebody else. When none is left, the filter is in `unsupported`.
- A list that GitLab finds too costly with its checks comes without them, and `problems` says so.
- Lists stop at the last tenth of an account's limit, where GitLab says how much is left, and leave it to what a person does.
- Several GitLabs: a project is asked only of the GitLab it is on. With accounts on more than one, name it `gitlab.example.com/group/project`; without the host it could be on either, so neither is asked. A path that begins with a host no account is connected to is asked of nobody, and a project on a GitLab that is not among the chosen `sources` is a line in `problems`.
- While one of several GitLabs gives no answer, its rows can be missing between the others'; `problems` says so. At the end of the others `next` is the cursor that was sent: ask for that part again later, and its rows come.
- Names to choose from wait 20 seconds at most, however many projects and accounts are asked.
- GitLab's lists cannot be filtered by checks or by what a review came to. Such a filter is in `unsupported`, and no rows come.
- An action in `can` names the function for it and the fixed part of its input. A comment has a `can` of its own: an answer to its thread, and for one the account wrote itself a change. Its text, and a description, go only over the one that was read (`was`). One that needs the person's approval says so in `blocked`, since a page cannot ask for that, or is [a click](#a-click-in-the-console) once the person turned that on. In [the person's own projects](#what-runs-in-the-persons-own-projects) the plain function is named where its own conditions hold for that change, and for a text that is there already only while it names nobody; only what is typed in, such as an `@`, can still make it refuse. A text with a line that begins with a slash and a word is blocked, since GitLab may carry that out. Deleting a comment asks everywhere.
- A part that GitLab failed on, or that is longer than what was read, is named in `unread`. A comment only members see says `hidden: "internal"`.

### A click in the console

With the setting `console_changes` at `all` or `small`, which is `off` by itself, a click on the pull requests or issues page of iii's console changes things on GitLab without an approval of its own. Every action that would be `blocked` with `needs_approval`, with `small` only [the small ones](#small-changes), then names `gitlab::items::change`, and its fixed input is `{ do, fixed }`. The page sends what somebody fills in beside them:

```json
{
  "do": "mr_comment",
  "fixed": {
    "account": "home",
    "project": "group/project",
    "iid": 12,
    "title_now": "Fix the till"
  },
  "body": "Looks good."
}
```

- **The same change.** Each `do` stands for one function that asks. It is read by that function's contract and runs the code that function runs after its approval, so it is checked and fails the same way. A field in `fixed` counts, whatever was filled in under its name.
- **No more than it says.** A `do` takes only its own fields: `mr_labels` cannot close a merge request, and `mr_edit` refuses a title that makes it a draft or takes that away, which `mr_draft` and `mr_ready` are for. Merging, merging later and approving need `sha`, the commit that was shown, and fail when a newer one is there. Nothing else can be done this way: no function by its id, no request of the caller's own.
- **What can set off a merge.** An approval, a resolved thread, a new title or text, and no longer being a draft can set off a merge that waits to happen by itself. For those `fixed` has `auto_merge_shown`: `set`, `not_set`, or `unknown` where GitLab does not say, which is warned of like `set`. GitLab is asked once more right before the change. When it is otherwise by then, or the call does not say what was shown, nothing is changed (`ChangeRefused` with `changed`). GitLab has no write that depends on it, so a merge that is set in the moment between that look and the change is still set off.
- **What goes with it** is in `also`, for the person to read before: a pipeline that may deploy, approvals that go, environments that stop. It does not say whom GitLab tells, nor what depends on the text that is typed: whom it names, and which issues it closes.

| `do` | The function behind it | Asked once more on the page |
| --- | --- | --- |
| `mr_comment`, `mr_reply` | `gitlab::mr::comment-any`, `gitlab::mr::reply-any` | no |
| `mr_resolve`, `mr_review`, `mr_approve` | `gitlab::mr::reply-any`, `gitlab::mr::review-any`, `gitlab::mr::approve-any` | only while it is, or may be, set to merge by itself; a review only when it can approve |
| `mr_unapprove` | `gitlab::mr::approve-any` | no |
| `mr_edit` (title or text) | `gitlab::mr::edit-any` | only while it is, or may be, set to merge by itself |
| `mr_labels`, `mr_assignees`, `mr_reviewers`, `mr_milestone`, `mr_draft` | `gitlab::mr::edit-any` | no |
| `mr_ready`, `mr_reopen`, `mr_close` | `gitlab::mr::edit-any` | yes |
| `mr_merge`, `mr_auto_merge` | `gitlab::mr::merge-any`, with whether the branch is deleted | yes |
| `mr_stop_auto_merge` | `gitlab::mr::stop-auto-merge-any` | yes |
| `mr_update_branch` | `gitlab::mr::rebase-any` | yes |
| `mr_rerun` | `gitlab::pipeline::retry` | yes |
| `issue_comment`, `issue_edit`, `issue_labels`, `issue_assignees`, `issue_milestone`, `issue_reopen` | `gitlab::issue::comment-any`, `gitlab::issue::edit-any` | no |
| `issue_close` | `gitlab::issue::close-any` | yes |
| `edit_comment` | `gitlab::comment::edit-any` | no |
| `delete_comment` | `gitlab::comment::delete` | yes |

- **Who may call it.** Only a page of the console. Another worker, an agent's chat, `mcp-apps`, `approval-gate`, `iii call` and the worker itself are refused, and so are a call through an observer, one with any metadata, one without a name, and every call while the engine does not say who made it. **The engine says that a page of the console called, not which one or who sat at it. Choose `all` only where nobody else can connect to the engine.**
- **What was changed from the console** the worker writes down before it makes the change, in a scope of its own in iii's state worker (`gitlab.clicks`), and `gitlab::items::clicks` answers it, for a page alone: which change, of what, when, and whether GitLab took it, the newest 200. Never what was written, nor a title. What cannot be written down is not done (`unavailable`). So you can look at what was changed.
- **What stays of it.** The call's wide event has `change`: `do`, the project's path and the number of the item, comment, thread or pipeline once the function's contract read them, and for one that failed `failed` with the failure's name and `code` or `status`. Its time and `outcome` stand beside it. No text, title or description is on it. The engine keeps its newest 1,000 log records, for an hour. For longer, run [events](https://github.com/JustYannicc/iii-workers/tree/main/workers/events), which keeps wide events and searches them.
- Agents are denied it by name, in `agent-guard`'s default list and in `iii-permissions.yaml`. approval-gate never holds it.

#### Small changes

With `small` these alone are clicks, by their exact names in `src/contracts/items-click.ts`: `issue_comment`, `issue_labels`, `issue_assignees`, `mr_comment`, `mr_reply`, `mr_labels`, `mr_assignees` and `mr_reviewers`. Everybody sees them, and each can be taken back. Everything else stays `blocked` with `needs_approval`, and a call for it is refused. No setting adds to the list. Right before a small change the worker looks whether it may be made by a click alone:

- **It starts nothing**, as far as GitLab says. Needs an approval: a line that begins with a slash, a dollar sign or an exclamation mark and a word, blanks before it or not, as bots read commands (GitLab's own are refused in either setting), and everybody it names, in the text, as assignee or as reviewer, whom GitLab does not say to be a person: a bot, a service account, a group, `@all`, or a name nobody has. More than ten names are not looked up, and need one too.
- **The item is as it was shown:** the same number in the same project, and as open, closed or merged as the page showed it (`state_shown` in `fixed`). Otherwise, and where a call does not say how it was shown, nothing is changed (`changed`).
- **Not too many.** After twenty within ten minutes each needs an approval for an hour. Going on makes that no longer.

### Downloading a file

`gitlab::file::download` takes a `kind` and the fields that kind is found by. It answers `content`, `content_type` and `encoding`: text as `text`, anything else as `base64`. It only reads, so it asks nobody.

| `kind` | Fields | Which file |
| --- | --- | --- |
| `package_file` | `project`, `package_id`, `file_id` | A file of a package of any type. `gitlab::api::get` lists them under `/packages/{id}/package_files` |
| `generic_package_file` | `project`, `package`, `version`, `path` | A file of a generic package, by its names |
| `upload` | `project` or `group`, `secret`, `filename` | A file attached to a text or a comment, whose link there is `/uploads/{secret}/{filename}` |
| `upload_by_id` | `project` or `group`, `upload_id` | The same by its number, for maintainers and owners |
| `lfs_file` | `project`, `path`, `ref` | A file Git LFS keeps, not its pointer; a file LFS does not keep comes as it is. The default branch without `ref` |
| `avatar` | `project` or `group` | Its picture |
| `job_report` | `project`, `job_id`, `file_type` | One report of a job, such as `sast` or `codequality`, from GitLab 19.4 on. Some come packed with gzip, as GitLab keeps them. Six are [held back](#reports-that-are-held-back) |
| `export`, `job_artifacts` |  | Not here any more: always `NotOffered`, naming `gitlab::export::download` and `gitlab::job::latest-artifacts`, which take the fields these took |

Every file comes as it is, JSON and pages too. An answer says `blanked: true` when something in the file was changed on the way, such as the account's own token blanked in it, so it is not byte for byte what GitLab sent.

Where GitLab keeps files in an object store it sends the request on there. Connect follows over HTTPS, without anything of the account's; a store without HTTPS refuses with `NotOffered`.

No function reads these where GitLab keeps them in an object store: a Helm channel's `index.yaml`, the metadata of an RPM repository, the indexes and specs of RubyGems, and the files of a relations export. A person downloads them, or a package manager does.

### Reports that are held back

These can hold a secret in clear, and nobody can tell from outside whether one does. They fail with `NotOffered`, and a person opens them in GitLab, among the job's artifacts. `gitlab::api::get` refuses the same ones as `file_type` in its `query`, and the reads that hand out what is in them: a pipeline's `test_report` (its `test_report_summary` has only counts and is read), a project's `vulnerabilities` and `vulnerability_findings`, one vulnerability, and the download of a vulnerability export.

| `file_type` | What can be a secret in it |
| --- | --- |
| `dast`, `api_fuzzing` | The scan's requests and answers, with their headers and bodies: [the schema](https://gitlab.com/gitlab-org/security-products/security-report-schemas) has them under `vulnerabilities[].evidence`. A sign-in, a cookie or a token the scan used can be among them |
| `dotenv` | The job's variables |
| `junit` | What the tests printed (`system-out`, `system-err`, a failure's message). GitLab replaces masked variables in a job's log, not in a report, so read `gitlab::job::log` |
| `sarif` | What any scanner found, one for secrets too |
| `secret_detection` | The secrets that were found |

The others have measurements, counts, lists of packages and places in the code. Two quote more than that: `accessibility` pieces of the pages it looked at, and `sast` lines of the source, which `gitlab::repo::read` reads as well.

### An export

`gitlab::export::download` takes a `project` or a `group` and hands on the export that is finished; `ServiceRefused` with 404 when there is none. A person starts one in GitLab, which mails them about it. It has an id of its own, so that a deployment can keep it from agents, or have a person asked each time, without closing the other downloads: an export is [the whole project](https://docs.gitlab.com/user/project/settings/import_export/) as one archive, its repository and wiki, uploads, LFS files, snippets, issues and merge requests with every comment, its members, pipelines and the vulnerabilities found in it. A group's has its members, epics, wiki and subgroups, not its projects.

GitLab leaves CI/CD variables, webhooks, integrations and encrypted tokens out of a project's export, and runner and SAML tokens out of a group's. What people wrote into the repository, the issues and the comments is in it as it stands, and so are names, public email addresses, the addresses of people invited to the project and of those who committed, and custom attributes.

### What a build left behind

A build can leave anything among its artifacts, a `.env` with its secrets too, and GitLab does not look into them. So they come only through functions of their own, which a deployment can keep from agents without closing the other downloads: `gitlab::job::artifact` and `gitlab::job::artifacts` by a job's number, `gitlab::job::latest-artifacts` by a branch and the job's name. Close all three or none. `gitlab::api::get` refuses the paths of single files, of a branch's latest and of their list (`/jobs/{id}/artifacts/…`, `/jobs/artifacts/{ref}/…`), and any answer that is a zip.

Other reads can still hand on what a build made or printed, since nobody can tell from outside what is in it:

- **A job's log** (`gitlab::job::log`, or `/jobs/{id}/trace` through `gitlab::api::get`) has what the build printed. GitLab replaces the variables marked as masked in it, and only in the form they have.
- **A package or an upload** can be a build's result, or hold a secret somebody put there.
- **A report** that is [not held back](#reports-that-are-held-back) is the file the pipeline's configuration names as one, whatever that holds.
- **A release's links and Pages** come as addresses only: `gitlab::release::view` and `gitlab::api::get` read where they lead, and no function fetches it.

### What runs in the person's own projects

An approval gate sees which function is called, not with what. So a change that can run without a question is two functions with the same input:

- **The plain one,** such as `gitlab::mr::create`, runs without asking. It first reads from GitLab whose project it is, and refuses with `ServiceRefused` (status 403) before anything is written, naming the other one.
- **The one with `-any`,** such as `gitlab::mr::create-any`, does the same in any project, once the person approved exactly that call. Call it with the input the first one refused. Where a client cannot ask the person, such as iii's MCP door, it does not offer this one, and the refusal says to tell the person.

A project is the person's own when it is private, in their personal namespace, no fork, and nobody else is in it: no other member, inherited ones included, no invited group and no open invitation. It also passes nothing on: it has no integration, no webhook and no push mirror, since those tell others or copy the code elsewhere. GitLab is asked before every call, and its ids decide (the project's `owner` and the account's user), never the path. An answer that is missing, withheld or cut off by paging counts as somebody else's. A fork is left out because a commit, a merge request or a pipeline of it can reach the project it was forked from.

What else has to hold. Those marked * can start a pipeline, so they also run only [where nothing can start](#where-nothing-can-start):

| Function | Runs in the person's own project |
| --- | --- |
| `gitlab::branch::protect` | when no other rule matches any of the same branches, now or by its pattern: alone a rule only closes, beside another it can open what that keeps closed. And when no pipeline can run ([below](#where-nothing-can-start)) on the branches it matches, 20 at most, or on the default one, since a protected branch's pipelines get the protected CI/CD variables. The project has a commit and is no pull mirror |
| `gitlab::project::edit` | when it makes no topic this GitLab does not have yet: anybody can read a topic's name, signed in or not, from a private project too, and only an administrator deletes one |
| `gitlab::project::archive` | when it has no website, no domain for one and no forks: those do not come back when the project does. Nor an open merge request from or to another project, which can outlive the fork between them: archiving closes it and tells who is in it |
| `gitlab::mr::comment` | when it names nobody |
| `gitlab::issue::create` | when it names nobody and has a description that is not blank: without one GitLab puts in the project's default template, which may tell people and run commands |
| `gitlab::issue::close`, `gitlab::issue::comment` | when it names nobody and the person opened the issue: GitLab mails whoever sent one in by Service Desk |
| `gitlab::issue::edit` | when it names nobody, takes nobody else off and leaves out `confidential`, and the person opened the issue |
| `gitlab::mr::merge` * | when only what was read goes in, and it is all the person's ([below](#a-merge)) |
| `gitlab::mr::approve` | when the merge request is not set to merge by itself |
| `gitlab::mr::reply` | when it names nobody and the merge request is not set to merge by itself |
| `gitlab::mr::review` | when it names nobody, and with `approve` also when the merge request is not set to merge by itself |
| `gitlab::mr::rebase` * | when it comes from another branch of this project than the default one, and no open merge request is set to merge by itself. A rebase of the default branch would bring commits there without the question a merge asks |
| `gitlab::mr::stop-auto-merge` | when the project has no merge trains: one that leaves a train has those behind it start new pipelines |
| `gitlab::comment::edit` | when the new text names nobody, and on an issue the person opened |
| `gitlab::mr::edit` | when it names nobody, takes nobody else off, the merge request is not set to merge by itself, and it does not close it, which would run its environments' stop jobs. A new title, `draft`, a new target or `state: "reopen"` can start a pipeline, so then it is one of those marked * |
| `gitlab::mr::create` * | when it names nobody and leaves out `remove_source_branch: true` |
| `gitlab::branch::create` * | when no open merge request is set to merge by itself: a push has GitLab look at those again |
| `gitlab::repo::commit` * | when no open merge request is set to merge by itself, it goes to another branch than the default one, no YAML file is among the files or stands in a path, GitLab says that no path is a folder there or below a file, and the message names nobody. What goes straight to the default branch would get around the question a merge asks |

A merge request set to merge by itself does so once its last check passes. An approval, a resolved thread, or a draft made ready can be that check, and a push can have GitLab look again.

`start_branch` of `gitlab::repo::commit` makes `branch` new, and GitLab refuses when that exists already. The same name for both is refused here, by the `-any` function too: GitLab would take it as no new branch and commit to the one there is.

A path of a commit names one file. Where a whole folder has that name, GitLab would take all of it away for a file that is created, deleted or moved there, CI/CD files in it too, and spoil it for one made executable. So both functions first ask GitLab for the folders beside such a path, on the branch the commit starts from, and refuse with status 400 when it is one: name the files in it one by one. The same look finds a path below a file (`notes/a.md` where `notes` is a file), beside which GitLab can lose files, and refuses it unless the commit deletes or moves that file away first. A path below another one that the same commit writes a file to is refused before anything is read. Each folder that holds such paths is asked for once, with 50 requests at most, of 100 folders each. Where GitLab does not say, or that is not enough, `gitlab::repo::commit` names the `-any` function, and that one goes on, since the person said yes. GitLab before 16.1 does not know the question: there the plain one asks for everything but updates, and `-any` goes on without the look. A folder that appears between that look and the commit is still taken away: GitLab's commit call has no condition against it.

Both also refuse a path with a file mode of Git's and a blank in it (`100644 `), before anything is read: beside a path below a file, such a name can make GitLab write a folder in which that file is lost, and the approval line could not say so.

It names somebody when a text holds an `@`, any character written as its number or name (`&#64;`, `&commat;`), or a `%` with two characters, as in a link's `%20`, or when an assignee or reviewer is not the person. Every YAML file counts because GitLab includes only `.yml` and `.yaml` files, by patterns and from included files too; the file the project's settings name for its pipelines counts as well. So does a path below such a file (`.gitlab-ci.yml/x`).

#### A merge

`gitlab::mr::merge` runs without asking when all of this holds, and names `gitlab::mr::merge-any` otherwise:

- **The commit that was read goes in, now.** `sha` is given, `when_pipeline_succeeds` is not true, and GitLab never rebases it first (`may_rebase` is false). When the head is another one, it fails with status 409, and what came since has to be read first. GitLab's merge takes no target branch, so the worker reads the merge request once more right before.
- **Its checks passed, or it has none.**
- **The branch stays.** `remove_source_branch` is false, and the merge request is not set to delete it. Where nobody chose that, the merge tells GitLab to keep it, and GitLab does. GitLab has no way to restore a deleted branch.
- **It is the person's.** They opened it, from a branch of the project, and they opened every issue it closes, in the same project. Its title, its description, `merge_commit_message` and the messages of its commits name nobody, and close no issue that GitLab does not list yet. The project has no template for the message of a merge or a squash.
- **No other merge request goes along.** None is set to merge by itself, which the push to the target could set off or cancel. None into the same target has its head among these commits, since GitLab then marks it as merged too.
- **Nothing can start after it,** as [below](#where-nothing-can-start), with both branches concerned. With CI/CD on, two things more. The merge puts no configuration on its target: no file called `.gitlab-ci.yml` is among those of the merge request, in a folder either, and none is moved to the top, where Git could take along one the other side added. And no environment is up, since GitLab stops a merge request's environments with it, which runs their jobs.

Merges and edits of one merge request wait for each other in the worker, `-any` ones too, and merges go one after the other, whichever they are: within one running worker, since a second one knows nothing of the first. An edit waits 10 seconds at most and a merge 20, 10 for each of the two, then it fails and nothing was done; for one with `-any` that comes after the person's yes, which is used up, so they are asked again. Not held off is what changes in the very moment of the merge: a push to its target, what somebody does in GitLab itself, and another target GitLab gives the merge request by itself after a merge that deleted the branch it was to go into.

#### Where nothing can start

A pipeline's job can deploy by a plain script on a runner of the person's own, and a server can pull what is pushed. Nobody can see that from outside, so what can start a pipeline runs without asking only where none can start and nobody is known to pull:

- **No pipeline can start.** CI/CD is off in the project. Or there is no `.gitlab-ci.yml` on the branches concerned, the project names no other configuration, Auto DevOps is off, and no pipeline ever ran in the project, as one of a policy does without any configuration. The branches are the one a commit goes to or starts from, what a new branch starts from, and both of a merge request, also when it is merged. For a commit, a new branch and a merge also the target of every open merge request from the branch that is pushed to: GitLab looks at those after a push, and with merged results it runs what the target says.
- **Nobody pulls from it.** The project has no fork, no deploy key, no active deploy token and no agent for Kubernetes.

For a new title, target or state the merge request also has to come from this project: another target starts a pipeline of a fork's code.

Many GitLabs a company runs itself have Auto DevOps on for every project. There these functions ask until Auto DevOps or CI/CD is turned off in the project's settings.

A retry and a cancel always ask. They exist only where pipelines run, a cancelled deploy stops halfway, and GitLab goes on after a cancelled job that may fail.

**What the worker cannot see,** for commits and merges alike:

- who pulls by a personal token, which nobody can list;
- pipelines that were deleted: that none ever ran means that GitLab lists none;
- security scan profiles (a paid feature), which can start scans without a file;
- a policy that was set after the last push: it has never run here;
- an agent for Kubernetes of another project that watches this one;
- webhooks of a whole GitLab, which only its administrator can list;
- closing words of a GitLab's own (`gitlab_issue_closing_pattern`), which can close an issue the usual ones do not name;
- an automation of GitLab's paid plans that starts by itself on a merge, without a configuration file;
- people added to an issue by mail alone, on an issue the person opened;
- where a reference leads: `team/engine#4`, or the address of an issue or merge request, in a text or a commit message leaves a note there that it was mentioned, in another project too.

### What asks first

GitLab is where a team works, so a change that may give anybody a notice, show them something new or take something away runs only after the person approved exactly that call ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)). That is every function with `-any`, and those below that have none, in the person's own projects too. Without an approval-gate that keeps receipts they all refuse with `NeedsPersonApproval`. `gitlab::repo::commit-any` and `gitlab::mr::review-any` need more than that, whatever their size: [the person has to be shown the whole call](#a-commit-of-many-files).

| Function | Why it asks |
| --- | --- |
| Issues and merge requests with `-any` | GitLab mails those who follow them |
| `gitlab::comment::edit-any` | Others see other words under the account's name, and GitLab mails whoever the new text names for the first time |
| `gitlab::comment::delete` | Nobody gives a deleted comment back, and others may have answered it |
| `gitlab::pipeline::run`, `gitlab::job::play`, `gitlab::pipeline::retry`, `gitlab::job::retry` | What starts can deploy or message somebody, and may use CI minutes somebody pays for |
| `gitlab::pipeline::cancel`, `gitlab::job::cancel` | It can stop a deploy halfway, let the next stage start, or be the last thing a merge waited for |
| `gitlab::branch::delete`, `gitlab::repo::commit-any`, `gitlab::branch::create-any` | A push can start a pipeline. The worker cannot tell when none starts: Auto DevOps and execution policies need no `.gitlab-ci.yml`, and a policy overrules `[skip ci]`. Deleting a branch also closes its merge requests |
| `gitlab::branch::protect-any`, `gitlab::branch::change-protection`, `gitlab::branch::unprotect` | Somebody can push or merge who could not, or no longer, and which pipelines get the protected CI/CD variables changes |
| `gitlab::project::create-in-group`, `gitlab::project::edit-any` | Everybody who can open the project sees it, and anybody a new topic |
| `gitlab::project::archive-any`, `gitlab::project::unarchive` | Nobody can work in it any more, or everybody again, and its schedules start pipelines by themselves |
| `gitlab::project::change-address` | What others have that goes by its path breaks at once |
| `gitlab::project::change-merging` | It holds for everybody who merges there, and what a merge needs is a guard somebody set |
| `gitlab::project::change-features` | Others see what they could not before, or lose it, and CI/CD turned on starts pipelines |
| `gitlab::project::delete`, `gitlab::project::restore` | Everybody loses it, or can work in it again, and its schedules start pipelines by themselves |
| `gitlab::upload::create` | Others can open the file: in a public project anyone with its address, else everyone who sees the project, whatever issue it hangs on |
| `gitlab::member::add`, `gitlab::member::update`, `gitlab::member::remove`, `gitlab::invitation::create`, `gitlab::invitation::delete`, `gitlab::access-request::approve`, `gitlab::access-request::deny` | Somebody sees or may do what they could not before, or no longer; a new member can take a seat somebody pays for |
| `gitlab::variable::set`, `gitlab::variable::delete` | Everybody's next pipelines change, and a value replaced or deleted is gone |

The person reads one line of at most 256 characters. A number says nothing to them, so a call names what it is about, and nothing is changed when GitLab has it otherwise (`NotWhatWasApproved`):

- `project` is a full path; a number is refused.
- A branch goes by its plain name, since GitLab reads `refs/heads/main` as `main`: the long form is refused in every change. Only a pipeline schedule takes it, for a branch that shares its name with a tag, and its line then says `main`.
- `title_now` for an issue or merge request, `into` for a merge, `name` and `ref` for a job, `ref` for a pipeline, `thread_author` and `thread_starts_with` for a reply.
- People go by username (`assignees`, `reviewers`) and a milestone by title.
- `name_now` and `user_id` for a member, beside their `username`, with `role_now` and `expires_at_now` as they are; for a removal `through_groups` and `visibility`, which say whether they still get in.
- `push_now`, `merge_now` and `allow_force_push_now` for a branch's protection, with `other_rules` and `covers_default`, which say what the rest of the rules make of it.
- `can_open` for an upload, `replaces` for a variable (whether it exists already), and `remove_source_branch` for a merge: `false` fails when the merge request itself is set to delete its branch. `checks` for a merge: what they say now.
- `now` for `gitlab::api`: what each number in its path stands for.

The line names every field a call sends, with its value, what GitLab takes for one that is left out where that matters (a new issue all can read, a new variable for every branch, an active schedule), and everything it takes away. A long text is cut where that shows; people, projects, labels, addresses, files and accounts never are, and a branch only as said below. A call naming more than fits is refused, except [a commit](#a-commit-of-many-files) and a review, whose line then says how many files or comments there are and names those there is room for. What GitLab does along with a change is said too: a push (a commit, a new branch, a merge, a rebase) makes it look again at every merge set to wait that goes into that branch, and cancels one from it; a new title or a finished pipeline can let a set merge go, a cancelled job or pipeline can do that too or let a later stage start, a deployment among them, closing a merge request stops its environments, and a merge that deletes its branch gives up to four merge requests that were to go into it its own target ("retargets") and cancels the merges set to go into it. Whether a merge squashes is decided by the project, a rule of the target branch and the merge request together. GitLab passes over `squash: false` when they squash anyway, so such a merge is refused with `squashes_otherwise`. It also passes over `true` where one of them forbids it: refused where the project never squashes, but GitLab's API does not tell a target branch's own rule, so the line says "squashed unless a rule forbids it", as for a merge request that is opened. Without `squash` it says "may squash". Whether a merge request being opened keeps its branch is always said and always sent, whatever the project's setting; an issue opened without a description gets the project's default template, if it has one, with the people it mentions and the commands in it. A label that does not exist yet is made by putting it on something, and the line says so. Mentions and `closes #4` are read from the title, the description and the comment, and said also when the text itself is cut. A field a function does not take is refused by name.

Names and issues are looked for in the first 10,000 characters of a call's texts; of a longer one the line says that it may tell or close more.

Where that has no room, the line says it in fewer words, still plain ones. It leaves out nothing a call sets off and nobody it reaches, since that is not in the call and nobody could see that it is missing. It names the merge request a merge is about as `team/engine!12`, and says a folder several files of a commit share once, whole (`in src/engine: update start.ts, stop.ts`). Where that has no room either, it uses the fewest small words: `Ends branch, issues, envs` for what a merge takes along, `label followers, former` for whom a change tells. Each means what its capitals mean in the table below. For long names or many fields it says the rest in capitals, with a commit as `@` and its first seven characters, an issue as `team/engine#3`, and a merge request being opened as `team/engine: fix to main`. One `MAY` stands for all that follow it: `MAY MERGE, DEPLOY, PAID CI`. Then a branch may lose its middle (`feature/PLAT-1…start-faster`), only where the call's own number settles which one it is and GitLab is asked again before anything changes: the branch a merge request merges into, and the one a pipeline or a job runs on. A new target, a branch committed to and a merge request's branches when it is opened stay whole.

At the very end a commit leaves out how its files begin, then its message, and says `More: open the whole call`. What still does not fit is refused, or, for a commit, said by its numbers.

| In a short line | Means |
| --- | --- |
| `DEPLOY TO "production" OR OTHERS` | The same as `MAY DEPLOY`, with the first of the environments that are up |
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
| `REBASE?` | GitLab may put its commits onto the target before it merges them, without a new pipeline |
| `MAY CLOSE ISSUES`, `MAY TELL PEOPLE`, `MAYBE OTHERS` | A text longer than is searched may close issues, or name people |
| `SQUASH?`, `SQUASH ON?`, `SQUASH OFF?` | The project, the target branch or the merge request decides whether the commits become one; on or off unless a rule says otherwise |
| `MAY MOVE/CANCEL/MERGE MRS` | Up to four open merge requests that were to go into the deleted branch get the merge's own target, and merges set to go into it are cancelled; and what `MAY MERGE/CANCEL OTHERS` says |
| `CHECKS PASSED`, `CHECKS RUNNING`, `CHECKS FAILED`, `2 CHECKS FAILED`, `NO CHECKS`, `CHECKS UNCLEAR` | What the pipeline of the merge request's head says, a commit before it aside; unclear when it was cancelled or skipped, waits for a person, or GitLab does not show it. With `after CI` it is how they stand so far |
| `ENDS BRANCH+ISSUES+ENVS`, `ENDS ISSUES+ENVS` | The branch is deleted, the issues the merge request closes are closed, and the environments of its branch stop; without `BRANCH` it is kept, without `ENVS` none is up |
| `SEES ISSUES` | A guest sees a project's issues and comments; in a private project no code |
| `READS CODE+CONFIDENTIAL ISSUES` | Every role above guest |
| `MANAGES ISSUES`, `MANAGES SECURITY`, `PUSHES`, `RUNS CI` | What a planner, a security manager and a developer do besides |
| `LETS OTHERS IN`, `CI SECRETS`, `SETTINGS`, `ALL PUSHES` | A maintainer adds members, reads and changes the CI/CD variables and the settings, and pushes to protected branches |
| `PUBLISHES+DELETES IT` | An owner can also make the project public, move it and delete it |
| `LINK LETS ANYBODY IN`, `RESETS THAT ADDRESS'S ROLE+END` | An invitation's link works for whoever opens it. When an account has the address, it gets this role and end at once, in place of what it has in the project |
| `NOT TOLD`, `CAN ASK AGAIN` | Who was invited hears nothing when that is taken back; who asked to get in can ask again |
| `ITS LINK ENDS` | The link in the mail of an invitation taken back works no more |
| `MOVES THAT DATE` | Who changes members can move the day their own access ends |
| `A GROUP MAY GIVE MORE` | A lower role in the project leaves what a group gives |
| `MAY TAKE A PAID SEAT`, `MAY MAIL THEM` | On a paid plan a member can take a seat; GitLab mails them unless they turned that off |
| `NO LONGER IN AS A MEMBER`, `STAYS OUT AS A MEMBER`, `A GROUP MAY LET THEM IN`, `STAYS DEVELOPER THROUGH A GROUP` | Whether somebody removed still gets in. An administrator of that GitLab always does |
| `STILL READ IT`, `PUBLIC`, `MAY STILL READ IT`, `INTERNAL` | They read what everybody, or everybody signed in to that GitLab, can |
| `ENDS INVITATIONS THEY SENT+ON-CALL+ESCALATIONS` | What goes with somebody removed: invitations they sent that nobody took, and on paid plans their on-call shifts and the escalation rules that call them |
| `FORCE PUSH TOO`, `NO FORCE PUSH` | Whether who may push to a protected branch may also force push, which can drop others' commits |
| `"main": LOOSENED` | The new rule allows more on the branches of that rule than was allowed there: the most permissive counts |
| `"m*": ALLOWS MORE` | That rule matches some of the branches too, and allows more |
| `DEVELOPERS+ PUSH`, `DELETE`, `DEVELOPERS+ PUSH+FORCE PUSH ALL`, `DELETE ALL BUT DEFAULT` | Nothing protects the branch any more: every Developer and up can push, force push and delete it. The default branch nobody can delete |
| `"*": KEEPS FORCE PUSH ON` | That rule matches some of the branches too, and who may push there may still force push |
| `RULE "main" STAYS` | Other rules match some of the branches, and still protect those |
| `WAS …` | What the branch's rule says until now. In a change it stands only behind what becomes something else |
| `STILL PROTECTED` | Other rules match all of it, and allow what the line then says |
| `CI GETS PROTECTED VARIABLES`, `CI LOSES PROTECTED VARIABLES` | Pipelines of a protected branch get the CI/CD variables that are only for those |
| `ANY APPROVAL RULES SPREAD`, `ANY APPROVAL RULES END/SPREAD` | An approval rule or status check that named only this branch counts for every branch once its protection is gone; one for all protected branches no longer counts for it |
| `THE WHOLE GROUP CAN OPEN IT` | Everybody with access to the group, also through one above it or one invited, in their role there |
| `NOBODY CAN CHANGE IT` | An archived project can be read, and nothing in it changed |
| `ENDS WEBSITE+DOMAINS+FORK MRS`, `TELLS THOSE IN THEM`, `MAYBE FORK LINKS FOR GOOD`, `STOPS SCHEDULES+MIRRORS` | What archiving ends. Schedules and pull mirrors go on once it is back, the rest does not |
| `GONE FOR GOOD IN 1-90 DAYS (GITLAB.COM: 30)`, `OWNERS CAN UNDO TILL THEN`, `TELLS OWNERS/MAINTAINERS`, `TELLS OWNERS+MAINTAINERS` | A project marked for deletion, or brought back. How many days GitLab keeps it, its administrator sets. With `/` it mails the owners, and the maintainers too before GitLab 19.0 |
| `NOW READ-ONLY`, `NO SCHEDULES`, `NEW PATH BREAKS OTHERS' CI+IMAGES` | What marking it does at once: CI files other projects include from it, and images they pull from it, are not found at the old address |
| `OLD ADDRESS`, `OR LONGER IF TAKEN` | A project brought back has its old address, or that with five more characters where another project has it |
| `ALL CAN CHANGE IT`, `SCHEDULES+MIRRORS RUN`, `WEBSITE+DOMAINS STAY GONE` | What bringing a project back does |
| `BREAKS OTHERS' CI+IMAGES`, `MAYBE WEBSITE LINKS+CLOUD LOGINS`, `MAYBE WEBSITE LINKS` | What a new address breaks at once, since it goes by the project's path |
| `OLD LINKS+CLONES WORK TILL IT IS TAKEN` | GitLab leads links, clones and pushes on from the old address until another project takes that |
| `ENDS OLD LINKS TO team/motor FOR GOOD`, `CLOUD LOGINS FROM HERE STOP OR COUNT AS ITS` | That project was moved from the new address, and GitLab led the links to it on until now. GitLab gives jobs no ID token by a path another project had, or, before 19.1, one that a cloud may take for that project's |
| `LOOSENS MERGING`, `MRS BEHIND MERGE TOO` | A merge no longer needs a passed pipeline, or resolved threads, or a skipped pipeline counts as passed, or a merge request behind its target merges without a rebase |
| `A SET MERGE MAY FOLLOW` | A merge request set to merge by itself may go through with the next thing that happens to it |
| `MERGES MAY START NO CI`, `MERGES MAY START CI AGAIN` | A template has `[skip ci]` in it, or no longer: GitLab starts no pipeline when the last commit of a merge says so, unless a policy overrules it |
| `EACH MERGE NAMES @ada` | A template names somebody |
| `NO PIPELINE, NO MERGE` | With a passed pipeline needed, nothing can be merged where none runs |
| `MRS BEHIND NEED A REBASE` | With this method a merge request behind its target has to be rebased before it merges, by hand, with `gitlab::mr::rebase`, or by GitLab as it merges where the project lets it |
| `FOR ALL IN IT` | A project's settings hold for everybody who works in it |
| `OUTSIDERS READ WHAT IS THERE ALREADY` | A part of the project opens to people who are not its members, with all that is in it |
| `MRS+CI GO WITH THE CODE`, `PACKAGES+IMAGES STAY` | With the code turned off nobody can use merge requests and CI/CD either. Packages and container images have settings of their own, and stay |
| `JOB LOGS+ARTIFACTS FROM BEFORE TOO` | CI/CD opened to people outside the project shows them what every job printed until now |
| `OLD PIPELINES CAN BE LOOKED UP` | With CI/CD off GitLab still shows a pipeline by its number to whoever can open the project |
| `Reporters+`, `Planners+` | The project's members from that role on |
| `NO PIPELINES`, `SCHEDULES NEITHER`, `PUSHES+SCHEDULES START PIPELINES` | What CI/CD turned off stops, and turned on again starts |
| `WEBSITE OPEN TO ALL IF THIS GITLAB HAS NO ACCESS CONTROL` | A website is kept to some only where an administrator has turned access control for websites on |
| `SAME ADDRESS` | A new name leaves the project's address as it is |
| `MAKES TOPIC "x" FOR ANYBODY TO READ`, `FOR GOOD` | GitLab does not have that topic yet, or does not say. Its name can be read without signing in too, and only an administrator deletes one |
| `OLD ADDRESS OF team/engine ENDS FOR GOOD`, `CLOUD LOGINS FROM HERE FAIL OR COUNT AS ITS` | That project was moved from here, and GitLab leads the old address on until a new project takes it |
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
| `DIFF @1a2b3c4` | The diff the comment's line is counted in, by the first seven characters of its head commit |
| `LATEST DIFF` | The comment's line is counted in the newest diff when it is sent, later pushes too: neither `sha` nor `version` was given |
| `AND LATER PUSHES`, `+LATER PUSHES` | Commits pushed after the approval are merged or approved too: no `sha` was given |
| `after CI` | Once the pipeline passes |
| `ADDS ANY TEMPLATE`, `MAY TELL PEOPLE`, `RUN COMMANDS` | The issue has no description, so GitLab takes the project's default template, if there is one |
| `TELLS FOLLOWERS`, `WATCHERS`, `LABEL'S`, `FORMER`, `MRS` | Whom GitLab tells: who follows the thing, who watches the project, who follows a label put on it, who was assigned or asked before, and, of a merge, who takes part in a merge request from its target. Who is assigned or asked now is told too |
| `MAY CLOSE #4`, `TELLS @ada` | Which issues the text may close once merged, and whom it mentions. GitLab from 19.8 passes over "doesn't fix #4", an older one closes it |

GitLab tells whoever follows a thing of every change of an issue or a merge request, and a push whoever takes part in a merge request from that branch. A merge pushes to its target, so those in a merge request from that target hear of it too: `Tells followers, MRs`.

An edit answers with `before`, the thing as it was just before the change, and so does a CI/CD variable set or deleted, without its value; a deleted branch answers with the commit it ended at.

When a comment was sent and what follows it in the same call fails (closing the issue, resolving the thread), the failure says so: call again without the comment.

**Commands in a text.** GitLab carries out a line such as `/merge` in a comment or a description, through its API too, so a text with one is refused, naming the function that does it. A command is a slash in the first column, one word, then a blank or the line's end: `/usr/bin/env` passes, and so does one in a fenced block of code, after `> ` or after a blank. HTML, inline code over several lines and a quote's later lines are refused, though GitLab may skip them. A commit message is not a text GitLab runs commands from. `Closes #4` in one, or in a merge request's description, may close that issue once it is on the default branch, and the line says so.

### A commit of many files

This is about `gitlab::repo::commit-any`. `gitlab::repo::commit` runs without asking in the person's own project, so nobody has to read its files and none of these limits is its own: it looks at every path of the commit, and takes as much as one message of iii's holds, 64 MiB. GitLab itself takes 300 MB at once unless its administrator set another limit, and above 20 MB three such commits in 30 seconds.

A commit can hold more files than a line has room for. The person then reads how many of each there are, what is lost first, and that there is more to read:

> 40 files changed. Commit "Tidy up" to "main" of team/engine. May merge, cancel set merges, undo approvals, deploy, use paid CI, stop old CI, tell its MRs. More: open the whole call. As default account

- **Every commit, one of a single file too, runs only when the person was shown the whole call,** with every path and all that goes into the files. That takes an approval-gate that signs its answers and says so, a place that shows calls whole, such as Inbox's [decision page](https://github.com/JustYannicc/iii-workers/tree/main/workers/inbox#deciding-a-held-call), and the gate's [receipt key](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval#signed-receipts) in this worker. A commit allowed anywhere else, or in a worker without the key, is refused with `not_shown_in_full`. Without such a gate the reason is `no_gate` or `gate_without_receipts`, and `receipt_unsigned` for an answer it did not sign.
- **A commit of more than 95,000 characters is refused, and nothing changes.** The gate may still ask, and the line then says that it will be refused, and why. Inbox shows at most 100,000 characters of a call and offers no way to allow a longer one. Paths and contents count, and the names of the fields, about 28 characters for each file. Split such a commit, or push it with git.
- **What looks like a credential takes the way to allow it away too,** and ordinary code can look like one: `const token = createToken(user);` or `password: Schema.String,`. Push such a file with git.
- **The numbers count files deleted, moved, moved and rewritten, changed, and new ones, in that order,** each file once in each: `20 files deleted, 20 changed, 3 new`. Names follow where there is room. What goes into a file is in the whole call alone, and the line never says that it named it.
- **Everything the push may do, the project, the branch, the one it is made from, whom the message tells and what it may close stand in every line.** Where room is short only the message goes from it.
- **A commit whose project and branch have no room beside the numbers is refused.** Both together may have about 115 characters when the commit does one thing to its files, 85 when it deletes, moves, changes and adds some, and 60 when it also rewrites files it moves. A new branch has 18 more, less the name of the one it starts from beyond four characters. Make fewer kinds of change in one commit, or give the branch a shorter name.
- **A deleted file stays in the history of the branch,** so the line does not say that it is gone for good.

### A project itself

- **A new project is always private.** Left out, GitLab takes what its administrator set, which can be public. When GitLab makes it otherwise, or elsewhere, the call fails with `UnexpectedAnswer` and names it.
- **`gitlab::project::create` is for the person's own namespace alone,** where nobody else sees it, so it runs without asking. It is empty: a first commit can start a pipeline. In a group it is `gitlab::project::create-in-group`, which asks and can begin with a README.
- **A moved project's old address is left alone.** GitLab leads links, clones and pushes on from it until a new project takes that address, and then never again. So the address is looked at first: `gitlab::project::create` refuses with status 409 when a project is there or was moved from there, and names it. In a group `leads_to_now` says so, and the person reads that it ends. GitLab also answers that nothing is there for a project the account may not see: that one cannot be told. Nor can a group that was moved away from the address, whose projects' old addresses a new project there ends too.
- **Archiving can be undone, but not all of it.** GitLab takes the website away with its domains, and closes merge requests from and to forks. On a GitLab without the flag `keep_fork_relationship_on_archive` the link to forks ends for good. Pipeline schedules and pull mirrors stop, and go on by themselves once the project is back.
- **Bringing one back always asks,** in the person's own project too: GitLab does not show an archived project's integrations, so whether it reaches anybody cannot be told, and its schedules start pipelines.
- **`gitlab::project::edit` changes the name, the description and the topics.** `name_now` has to be what it is called now. New topics take the place of all it has, so `topics_now` goes with them, and the line says which fall out. `new_topics` names those this GitLab does not have yet or does not tell about: it makes them, anybody can read their names, whoever sees the project (signed in or not, unless an administrator of that GitLab turned that off), and nobody but an administrator deletes one. The answer's `before` has all three as they were; keep it, since the old description is nowhere else. Its address is changed [by itself](#a-new-address). How it merges is [another](#how-a-project-merges). Who can use what in it is [a third](#who-can-use-what-in-a-project). Who can open it is none of these: a person changes that in GitLab.

### A new address

`gitlab::project::change-address` changes the last part of a project's address: `team/engine` becomes `team/engine-2027`. It stays in its group or namespace; a person moves it to another one in GitLab. It always asks.

- **Links, clones and pushes are led on** from the old address until another project, group or user takes it. The answer's `address_before` has it, and giving it back works until then; that mails everybody again, and breaks what goes by the new path by then.
- **What goes by the path breaks at once:** CI files other projects include from it, whose pipelines then fail; images pulled from it; API calls and `CODEOWNERS` files that name it; the agents for Kubernetes of other projects that let it in by its path (`ci_access`); and its website, where it has no address of its own.
- **A cloud or a vault that trusts the project's jobs by its path** no longer does: the `sub` of [GitLab's ID tokens](https://docs.gitlab.com/ci/secrets/id_token_authentication/) has the path in it, unless the project is set up otherwise. The worker cannot see such a trust, so the line says "maybe".
- **An address another project was moved from** leads there until this one takes it, and then never again. `leads_to_now` names that project, and the person reads that it ends. Where a project or a group is at the address, it refuses with status 409.
- **Cloud logins at an address another project had.** [From 19.1 on](https://docs.gitlab.com/administration/settings/continuous_integration/#jwt-restriction-for-reclaimed-project-paths) GitLab gives a project no ID token that names it by a path another one had before, so every login of its jobs to a cloud or a vault stops, whatever is trusted there. The way out has two halves, both a person's: `ci_id_token_sub_claim_components` of the project begins with `project_id`, and the trust at each cloud or vault is changed to that, since the tokens name the project by its number from then on. From 19.4 on an administrator can turn the restriction off for the whole GitLab. Before 19.1 its jobs are let in wherever the other project's old path is still trusted. An address of a project that was deleted does the same, and nobody can see that beforehand. All of this holds for a new project at such an address too.
- **When GitLab does not say that it finished,** the project is looked at by its number. When it has the new address, the answer says so, with `look_at`; a second try then sends nothing.
- **GitLab mails the project's owners and maintainers** that it moved.
- **Container images** go along where GitLab can rename them. Where it cannot, it refuses the change, and nothing happens.
- **Too long for the line** is a project with a path from about 60 characters on, or from about 30 where the new address ends old links to another one. A person changes it in GitLab, under Settings, General, Advanced.

### How a project merges

`gitlab::project::change-merging` changes the merge method, squashing, whether a merge needs a passed pipeline or resolved threads, whether new merge requests are set to delete their branch, and what merge and squash commits say. It always asks, in the person's own project too: `gitlab::mr::merge` runs there without asking by what these settings are.

```sh
iii call gitlab::project::change-merging account=work project=team/engine merge_method=ff merge_method_now=merge
```

- **Only what changes is given.** A true or false is the opposite of what it is now. A method, a squash option and a template need what they are now beside them (`merge_method_now`). All of it is read again after the approval, and nothing changes when any of it is otherwise. `gitlab::api::get` of the project answers them.
- **With `only_allow_merge_if_pipeline_succeeds` nothing merges where no pipeline runs,** so a project without CI/CD can then merge nothing.
- **A template is in every merge from then on.** The line says which issues it may close, whom it names, and that merges may start no pipeline when it has `[skip ci]` in it, or may start them again when it no longer has. GitLab reads the last commit of a merge alone: the merge commit, or with fast-forward the squash commit. So a change of the method alone also changes which template counts, and the line cannot say what is in one the call leaves out.
- **It LOOSENS** when a merge can go through that could not before: also with merge commits in place of the other two methods, which want a branch that is not behind its target. Nothing merges the same minute, but one set to merge by itself may go through with the next thing that happens to it.
- **A group's rule stays in force.** GitLab takes and answers the project's own value here, and what a group above asks for comes on top when merging. So `changed` can be true and nothing merge without a pipeline.
- **It is done when `changed` is true.** Otherwise `why_not` names what is not as asked. `before` has what it was. When GitLab does not say that it finished, the project is looked at again: `settings` is what it has, and `look_at` says so.
- The rest of a project's merge settings (approvals, merged results, merge trains, the default text of a merge request) a person changes in GitLab.

### Who can use what in a project

`gitlab::project::change-features` turns parts of a project on or off, or opens them to more or fewer people. It always asks.

```sh
iii call gitlab::project::change-features --json '{"account":"work","project":"team/engine","visibility_now":"public","changes":[{"feature":"wiki","now":"private","to":"enabled"}]}'
```

- **A level means whom it lets in:** `disabled` nobody, `private` the project's members, `enabled` whoever can open the project, and `public` anybody at all, for the website (`pages`) and packages alone. So a call gives `visibility_now`, who can open the project, and the line says people, not levels: `wiki for anybody, signed in or not, instead of members only`.
- **Some parts are for fewer.** At `private`, merge requests, container images and environments are for members from Reporter on. For packages `private` lets in whom `enabled` does: GitLab holds it only against some CI job tokens, so packages are off, on, or open to anybody. Feature flags, infrastructure, monitoring and security never let in anybody from outside, at any level. Forking needs an account. In a private project `enabled` lets Planners read merge requests, and `private` does not.
- **A change that lets in the same people as before is refused,** and so is a level GitLab does not take for a website: `enabled` in a private project, `public` in a public one.
- **Opened to others, a part shows what is in it already,** from before too: with CI/CD the logs and artifacts of every job. What opens stands first in the line. Packages of a public project anybody can read as long as they are on.
- **Turned off, a part keeps what is in it,** and has it again when it is turned on. Two things do not come back: to-dos on issues and merge requests of those who can no longer see them, and, where the code or merge requests were open to all who can open the project, that open merge requests from forks allow commits from members.
- **With the code go merge requests, CI/CD, forking, feature flags and environments.** Packages and container images do not: turn those off by themselves.
- **Merge requests and CI/CD cannot be open to more people than the code.** Change them in the same call. Where one call has no room, close merge requests and CI/CD first and the code after, and open the code first.
- **CI/CD turned off** starts no pipeline, but an old one can still be looked up by its number, by whoever can open the project. Turned on again it starts pipelines with the next push and by its schedules.
- **Packages have two switches in GitLab,** a level and an older one, and which counts depends on its version. Both are set, and `changed` is true only when both are as asked.
- **A website is kept to some** only where an administrator has turned access control for websites on. GitLab does not tell, so the line says it. A group or an administrator can also keep one closed that is set to open.
- **`changed`, `before` and `look_at`** are as for [merging](#how-a-project-merges). Who can open the project as a whole is none of these: a person changes it in GitLab.

### Deleting a project

- **GitLab first only marks it.** From then on it can be read and nothing in it changed, and after some days GitLab deletes it for good: 30 on GitLab.com, elsewhere 1 to 90, as its administrator set. GitLab does not tell how many, so ask whoever runs it. Until then `gitlab::project::restore` brings it back.
- **From GitLab 18.3 on.** An older one may delete at once, depending on its plan and on where the project is, or end the project's website, its domains and its links to forks for good when it marks it. So on an older one, or one that does not say its version, `gitlab::project::delete` refuses with `NotOffered` and deletes nothing.
- **Never at once.** Nothing in this worker deletes a marked project before its time; `gitlab::project::delete` refuses one that is marked already, with status 409.
- **Its name and address change right away:** `team/engine` becomes `team/engine-deletion_scheduled-42`. The answer's `address_now` has it, and `gitlab::project::restore` takes that one. The old address leads links, clones and pushes there until another project takes it. It does not lead on the CI files other projects include from it, whose pipelines then fail, nor the images others pull from it. The project's own schedules stop. GitLab mails its owners, and before 19.0 its maintainers too.
- **It is done when `marked` is true.** GitLab also accepts the call, and marks nothing, where a group above the project is marked: `why_not` says so. It also says when GitLab took the call and could not be asked afterwards.
- **Bringing one back always asks.** Its schedules start pipelines by themselves again. Where another project has the old address by now, name and address get five more characters: the answer has both. GitLab mails its owners and maintainers that it moved.
- **Its owners can bring it back,** unless this GitLab lets only administrators delete projects: then only they can. Outside GitLab.com and GitLab Dedicated an owner can also delete a marked one for good before its time, in GitLab.
- **A project that was archived before** can come back otherwise: GitLab 18.3 to 18.10 may bring it back out of the archive too, a newer one leaves it there. The answer's `archived` says which.
- **Too long for the line** is a project with a path from about 60 characters on. A person deletes it or brings it back in GitLab, under Settings, General, Advanced.
- **If whoever marked it is no longer an owner when the days are over,** GitLab brings the project back by itself instead of deleting it.

### Protected branches

`gitlab::branch::rules` reads what a change needs: the project's own rule of a name (`rule`), and every other rule that matches some of the same branches, the group's too (`other_rules`).

```sh
iii call gitlab::branch::rules account=work project=team/engine name=main
# { "covers_default": true, "other_rules": [], "rule": { "push": "nobody", "merge": "maintainers", "allow_force_push": false, "is_plain": true, … } }
```

- **When several rules match a branch, [the most permissive counts](https://docs.gitlab.com/user/project/repository/branches/protection_rules/).** So a new rule can open what another one keeps closed, and the line says which: `This LOOSENS what "main" protects`. Where another rule allows more than the new one, the line says that too. Force pushes are on for a branch as soon as one of its rules has them on, for everybody any of its rules lets push, so two rules can allow together what neither does alone. The worker works both out from `other_rules`, and reads them again after the approval; when they are others by then, nothing changes.
- **`push` and `merge` are `nobody`, `administrators`, `maintainers` or `developers`,** each with the roles above it. Who may push may merge too. Administrators are for a GitLab of one's own.
- **A name with `*` is a pattern,** and holds for branches made later. `has_branches` of `gitlab::branch::rules` says whether any branch matches it today: one with a slip in it protects nothing.
- **Protecting also gives something:** the branch's pipelines get the CI/CD variables that are only for protected branches, and may run on the runners kept for those. So `gitlab::branch::protect` asks where a pipeline can run.
- **A rule stays for what comes later.** A schedule, a trigger, a runner or a protected variable that is set up or turned on afterwards, CI/CD itself too, finds the branch protected. With `push: "nobody"` on a wide pattern such as `*` the person's own pushes stop too, and so do those of deploy keys and jobs. Taking a rule off asks.
- **A role is changed in its place,** so the rule is never taken off in between. Some GitLabs change it only on their own page and pass over it here, but take the rest of the call. So force pushes are turned on in a second request, once GitLab has the roles that were approved. `changed` is true only when all of it is as asked; otherwise `why_not` says what is not, and what did change.
- **Only a simple rule is changed or taken off** (`is_plain`): one role for pushing, one for merging. `gitlab::branch::protect` brings back those two and force push. What else hangs on a rule goes with it for good: that approval rules and status checks name it, and its own squash and approval settings, none of which GitLab shows here. One that names people, groups or keys, asks code owners, or says who may take it off refuses with `NotOffered`; a person does it under Settings, Repository, Branch rules. So does a group's rule, which holds for every project in it.
- **Unprotected,** a branch no other rule matches can be pushed to, force pushed and deleted by every Developer and up; the default branch nobody can delete. Where another rule matches some of a pattern's branches, the line says that those stay protected. An approval rule or a status check that named only this branch counts for every branch from then on.
- **A project with 100 rules or more is refused,** since GitLab lists 100 and leaves the others out.
- **Too long for the line** can be a change in a project with a long path, mostly taking the protection off `*` where other branches have rules of their own: the project's path and its other rules leave no room then. A person does it in GitLab, under Settings, Repository, Branch rules.

### Who is in a project

`gitlab::member::list` turns a name into a username: `search` is a part of either. Its `role` is the most somebody can do there, whether their own or a group's.

`gitlab::member::view` says what a change needs: the person's own role in the project and when it ends (`member`), what a group gives them besides (`through_groups`), and who can open the project (`visibility`).

```sh
iii call gitlab::member::view account=work project=team/engine username=grace.hopper
# { "member": { "role": "developer", "expires_at": null, … }, "through_groups": "none", "visibility": "private", … }
```

- **A role is said by what it lets somebody do,** as [GitLab's page of permissions](https://docs.gitlab.com/user/permissions/#project-permissions) has it: `guest`, `planner`, `reporter`, `security_manager`, `developer`, `maintainer`, `owner`. A maintainer and an owner can let others in themselves, and move the day their own access ends.
- **One person a call, by username, id and full name.** A username that was given up can go to somebody else, so nothing changes when the id or the name is another by then.
- **`expires_at` is the day access ends,** and does not count any more: they cannot open the project from its start on. A short line says only `until 2027-03-31`. `null` is no end. A change always takes both, the role and the day.
- **Only a role in the project itself is changed or removed.** Whom a group lets in is changed in that group. GitLab refuses a role below the one a group above the project gives.
- **`through_groups` is `none` only when nothing can be left out.** GitLab leaves a private group out of its lists without a word unless the account is in the group it is invited to. So the account itself has to be in every group that is asked, the project's own and those invited to it, and the GitLab has to be 17.4 or later, where a setting cannot leave such groups out. Everything else is `unknown`, and the line of a removal then says that a group may still let them in. A removal answers with `still_in` where that is certain.
- **"As a member they can no longer open it" is about members.** An administrator or an auditor of that GitLab opens every project. What somebody copied or forked stays theirs, issues and merge requests stay assigned to them, and a deploy key or a project access token they made as a maintainer goes on working: look at both when somebody leaves.
- **With somebody removed** go the invitations to the project they sent and nobody took, their to-dos there where they can no longer open it, and on a paid plan their on-call shifts and the escalation rules that call them.
- **GitLab may mail them** about a new role or end date, unless they turned such mails off.
- **A paid seat.** GitLab does not say beforehand whether a new member takes one, so the line says that it may. It leaves that out when only the day changes, and when somebody above guest gets another role, since [GitLab counts them already](https://docs.gitlab.com/subscriptions/manage_seats/#billable-users).
- **Done is what GitLab says is done.** `added` and `changed` are false, with `why_not`, when an administrator has to agree first, when they wait for a seat, or when GitLab answers with another role or day.
- **Too long for the line** can be a change of both the role and the day in a project with a long path: first change the role, then the day.
- **Refused with `NotOffered`:** the account's own role, which it could not give back to itself, somebody whose role is one of that GitLab's own (`custom_role`), whose rights no line could tell, and a change of somebody who still waits to be let in (`awaiting`). A person does these in GitLab, under Manage, Members.
- **Undone** with `before`, which a change and a removal answer with: the role and the day as they were.

**Letting in who is not there yet.** GitLab lists open invitations under `/projects/{project}/invitations` and who asked to get in under `/access_requests`; `gitlab::api::get` reads both, the invitation's token withheld.

- **An invitation goes to one address in plain letters,** and whoever opens its link can take it. A host with other letters comes as `xn--…`, and both lines say what it reads as: `(READS AS "exämple.com", with ä)` behind one at `xn--exmple-cua.com`. Where that has no room, as in most invitations, such a host is said once, in its letters. Letters of another alphabet are always named, in capitals.
- **When an account has that address, GitLab sends no link.** It gives that account the role and the end at once, in place of what it has in the project: a lower role too, and no end where there was one. GitLab does not say which account it is, so the answer is `has_account`: look with `gitlab::member::view`, since it can also be held back until an owner agrees or there is a seat. The account's own addresses are refused with `NotOffered`, and so is the public address of somebody with a role of their own in the project: `gitlab::member::update` changes their role, and its line shows the one they have. GitLab finds nobody by an address they keep to themselves.
- **`outcome`** is `invited`, `has_account`, `not_done` with `why_not`, or `unknown` when GitLab took it and could not be asked again.
- **Too long for the line** can be a maintainer or an owner with an end in a project with a long path: invite with no end or in a lower role, and change it with `gitlab::member::update` once they are in.
- **An address that is invited already is refused with `NotWhatWasApproved`,** since GitLab would change the invitation there is. Take that back first.
- **GitLab reminds them** after 2, 5 and 10 days, sooner when the end is near, and drops an invitation nobody took after 90. Of one taken back nobody is told. When there is none to take back any more, somebody may have taken it: look who is in the project.
- **Who asked is let in with no end;** `gitlab::member::update` sets one. The membership is read again afterwards, and `added` is true only when it is there in the role that was approved: GitLab can make somebody a guest instead, or not let them in when no seat is left. When it cannot be read, `why_not` says so. Called again for somebody who is in by then, it sends nothing and answers how they stand.
- **Turned down,** they get a mail, unless they turned such mails off, and can ask again.

How it is read is from GitLab's documentation and its source at 19.8.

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

Everything else refuses, whatever the person says, and is done in GitLab: who may do what in a group, transfers and shares, tokens and keys, webhooks, integrations, mirrors and imports, a project's or group's own settings, a group's variables, members and rules for branches, protected tags and environments, moving or deleting a project, its address and who sees it, and the whole instance. So do fields that do more than a line can say: an issue's type, an environment's tier, archiving a label. As with any change in GitLab, a project's webhooks and integrations hear of these writes.

An approval rule is changed in GitLab too: a change of one takes off the approvers it does not name, all but groups the account cannot see, so a call that leaves out `user_ids` (or `usernames`) or `group_ids` is told which.

What another function here does refuses with that function's name; `repository/commits` and `repository/files` are `gitlab::repo::commit`.

GraphQL is not offered. The worker itself sends queries of its own, never a caller's (`src/folders-there.ts`, `src/linked.ts`).

**To follow one thing, use the watch of that thing.** The three `gitlab::on-…` [events](#events) are for whatever changes among all that is the account's own.

**What cannot be done yet.** Each is a function that fails with `NotOffered`, naming why and the route planned, and sends nothing:

| Function | Why not yet | Planned route |
| --- | --- | --- |
| `gitlab::job::terminal` | A job's terminal is a WebSocket session, connect carries one request and its answer, and a command in it does whatever the job may, with its secrets | None for an agent: a person opens the terminal in GitLab |
| `gitlab::token::create` | GitLab shows a new token once, and connect blanks it rather than keeping it | connect writing that field to the secret store and answering with its `secret://` name |
| `gitlab::variable::set` with `masked` | A secret never passes through a function | connect filling a body field from a `secret://` name as it sends |
| `gitlab::file::download`, `gitlab::job::log`, `gitlab::job::artifact`, `gitlab::job::artifacts`, `gitlab::job::latest-artifacts`, `gitlab::repo::archive` above 10 MB | Larger than connect hands on | raise connect's `most_answer_megabytes`; a `Range` header per call for logs |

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
| `gitlab::items::on-change` | For a page or a list: the ids of merge requests and issues to read again (`items`), their projects (`places`), and `by`: `worker` for a change made through this worker, told at once and also when GitLab did not say whether it was made, `service` for one seen on GitLab |
| `gitlab::on-pipeline-finished` | A pipeline the account started, in any project, once it is over: `kind` `succeeded`, `failed` or `canceled`, `pipeline_id`, and `merge_request_iid` where GitLab names one. GitLab 19.3 or later |

The three about the account carry `account`, `project` (its numeric id), `iid` for the first two, `at` (GitLab's time, in UTC) and `event_id`. `by_account` says whether the account itself opened, merged, closed or reopened it, and is left out where GitLab does not say who did, as for `changed`. None carries a title, a text, a label, a branch or a person: read those with `gitlab::mr::view`, `gitlab::issue::view` or `gitlab::pipeline::view`, which take the event's own fields.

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
- **Gone with the account.** The cursor and what is due behind it are deleted from `state` when the person removes the account on Connections, through [`removed-accounts`](https://github.com/JustYannicc/iii-workers/tree/main/packages/removed-accounts). The cursor holds ids, times and states, never a title or a name. What is kept of a watch goes the same way, after a last event (`stopped_because: "unreadable"`) to whoever still observes it.
- **Bounded.** A change the engine refused stays due until it goes out; one that may have been sent is tried `eventAttempts` times, then passed over with `gave_up`. While `dueLimit` changes wait, the look is held and says `due_full`. A record that cannot be read is named under `unreadable` and passed over.

`live/events.ts` proves it on a scratch engine against a GitLab in memory: changes in two accounts, and around a restart of the worker, each once, with no word of theirs in an event, the engine's logs or what is kept. How the lists behave is from GitLab's documentation, its source and public projects; no connected account was used.

A watch follows one thing for one chat, until it is done:

| Event of a watch | Reports |
| --- | --- |
| `gitlab::mr::on-event` | A watched merge request's newest pipeline failed (`pipeline_failed`, each failure once), it is in `conflict` or `needs_rebase` (again at a newer commit that still is), a reviewer asks for changes (`changes_requested`), somebody else `commented`, in a review thread too, or it can be merged now (`mergeable`). Last: `merged`, `closed` or `gone` |
| `gitlab::issue::on-event` | A watched issue was `assigned` to the account, somebody else `commented`, or its due date changed (`rescheduled`). Last: `closed` or `gone` |
| `gitlab::pipeline::on-event` | A watched pipeline waits for a person to start a manual job (`waits_for_person`). Last: `success`, `failed`, `canceled`, `skipped` or `gone` |

Choose a `watch_id`, observe the event filtered on `input.watch_id`, then call the `::watch` function with it, the thing and `expires_at`. Each event carries `watch_id`, `items`, `final_event`, `stopped_because`, `snapshot` (ids, states and days) and `event_id`. The names above are the `kind` of an item, and each item has its own `event_id`: act once per item. Never a title, a comment, a person or a project's path: read them with the `::view` functions, `gitlab::mr::discussions` and `gitlab::issue::notes`.

The account's own comments are no news, nor are GitLab's notes, a push, a label, a new title or a pipeline that passed. While GitLab tests a merge again or a pipeline runs, nothing is told, and `mergeable` does not come a second time for it. Comments alone, ten events in a row, end the watch as `no_progress`. News waits while nobody observes; an hour of that ends the watch. What a watch found and never told is `untold` in `::watch-status`, and in the answer of the `::watch` that starts it again.

`gitlab::items::on-change` is not one of these three. An observer may give args: `places` (`[{ host, scope }]`) for some projects only, else what concerns the connected accounts, and `kinds`. While something observes it, the worker looks, so that a page needs no timer (`watches` in `gitlab::items::sources`):

- **What somebody has open** (`ids`, at most 50, as `gitlab::items::list` gives them): each is read again when `gitlab::items::read` said to ask again (`refresh_after_ms`: a minute, half of one while its pipeline runs, a quarter of an hour once it is merged or closed), once however many observe it, and told when the answer is another one. It is compared with the last answer that was given out, so nothing is lost between a page's read and its observer. That GitLab works out again whether it can be merged is no news; when it knows, that is compared with the last it knew, and a page that read it meanwhile is told in any case. An observer with `ids` alone hears of those only and no list is looked at for it; with `places` or `kinds` too, of both. An hour with one merge request open and nothing happening is some 490 requests, more in a project of the person's own. With more than 20 open in all, each is read less often, and past 200 the rest is not looked at.
- **The lists**, every two minutes: one request for each project and kind, and without `places` three for the merge requests and two for the issues of each account. One more for each account asks how the open merge requests stand that its lists gave out, the last 100: a pipeline that finishes or runs again moves no merge request's time, nor does one say so that is no longer the account's. That GitLab works out again whether one can be merged is no news here either; a page whose list was read meanwhile is told once it is known. The first look begins where the list was read that the page has. A round takes 40 lists; with more, each is looked at less often. What it can't see: an issue that is no longer the account's, a merge request further back than those 100, and an approval that moves no merge request's time.
- **When GitLab stops answering** for something a page has, or asks to wait, there is one call, and one more when it answers again; for lists without `items`, one for all of a host that a round finds so. In between the page is given the last answer, with `late`. The last tenth of an account's limit counts as such a wait: what is open already is then not asked for again, not by the page's own read either, unless a change is known or a person asks with `fresh`; one that nobody has open is opened all the same. Such a wait is as long for many open items as for one, and during an outage one open item a minute tries for all of its GitLab; when it gets an answer, the others are read. A list whose own question goes on failing while the look works is told of less and less often, every 15 minutes at the least.
- **When the accounts are others**, as after a person signed in again, there is one call without `items` and `places`.
- **Whoever reads after a call gets nothing from before it,** without `fresh`: also a list, when it was the merge request's own look that found the change. Only what that look has just read is given as it is, so that all windows share it.

A watch that sees a change tells it too. So does every function here that changes a merge request or an issue, `gitlab::api` included, once it is done or may have been: nothing is told of one GitLab refused, or of a draft only the account sees. Several can come one after another and one can come twice, so wait a moment and read once. It is not kept over a restart, and a change while nobody observed is not told.

## What never comes back

Connect withholds GitLab's credentials from its answers, each field only on the endpoints that carry it, so a field that only shares a name comes back as it is (a DORA metric's `value`, a custom attribute's `value`, a `token` key inside a file):

| Field | Withheld on |
| --- | --- |
| `value` | CI/CD variables: a project's, a group's, the instance's, a pipeline's and a pipeline schedule's |
| `token` | Trigger, deploy, project, group, personal, impersonation and service account tokens, made or rotated; a group's token inventory; cluster agent tokens; runners; the feature flags client |
| `secret` | OAuth applications, the instance's and a group's |
| `token`, `password`, `api_key`, `api_token` | A project's and a group's integrations |
| The instance's keys and secrets (`akismet_api_key`, `slack_app_secret`, `elasticsearch_password` and others) | The instance's settings, which an admin reads |
| `access_token`, `runners_token`, `runners_registration_token`, `invite_token` | Every answer but a downloaded file |

Two values that are not secrets come back withheld, because their answers carry secrets under the same name: every CI/CD variable's value, masked or not (a `/variables` answer does not say which are secrets; `gitlab::variable::list` gives names and flags), and a pipeline schedule's inputs' values, which share their answer with its variables'.

A path spelled so connect would not match it to its endpoint (`variables.json`, `admin%2Fci%2Fvariables`) is refused before it is sent.

**Nothing sends a credential either.** No write in the list above takes one, and `gitlab::api::get` refuses one in its `query`. Setting a secret waits on connect filling a field from a `secret://` name as it sends; until then a person sets it in GitLab. Secure files, Terraform state and the support PIN hand over secrets whole, so no function reads them.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No GitLab account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | GitLab no longer takes the token: it expired or was revoked | A person opens its `sign_in_url` |
| `ServiceUnavailable` | GitLab or connect could not be reached, or did not answer in time | Try again later; for a change, look first whether it is there, since GitLab may have done it |
| `ServiceRefused` | GitLab answered with an error, such as `404 Project Not Found`, or with a redirect that is not followed; `redirected_to` names another host when it leads to one, but not for `gitlab::api` | Read its `reason`. A change that was redirected to another host may have happened: look before sending it again |
| `LineNotPlaced` | A comment on a line has no place in the diff that was read, GitLab no longer has that diff, or `sha` alone does not say which it was; nothing was posted | Read `gitlab::mr::diff` again and comment with the `sha` and `version` it gives |
| `ChangeRefused` | A click in the console was not even tried: `forbidden`, the call is not a page's own; `unsupported`, `console_changes` is off; `needs_approval`, with `small` a click alone is not enough for it; `unavailable`, it could not be written down; `invalid`, this change does not take that input; `changed`, what the page showed is otherwise by now. Nothing was changed | Its message says which |
| `NotDone` | A change that is neither done nor simply refused; `code` says which way ([above](#how-a-change-ends)) | For `half_done`, `timeout` and `unavailable`, read the thing again before sending anything; for the others, read it again and ask anew |
| `UnexpectedAnswer` | GitLab answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `AnswerTooLarge` | An answer other than a download or a log is larger than connect hands on (10 MB unless set otherwise) | For a list or a diff, ask for a smaller page; otherwise raise connect's `most_answer_megabytes` |
| `NeedsPersonApproval` | The person has not approved exactly this call | Ask them; `reason` says what is missing |
| `NotWhatWasApproved` | GitLab has the thing under another name, on another branch or open to others than the call says, or a person in another role; nothing was changed | Read it again and ask with what it says now |
| `CallFailed` with `invalid_input` | A call no approval helps: a command in a text, a project by number, a field the function does not take, a write `gitlab::api` does not know | Its message says what to do instead |
| `NotPossible` | Something only the person does to their own account | Tell the person where in GitLab |
| `NotOffered` | A capability this worker cannot serve yet, a member or a rule for branches it does not change, a download above connect's limit, or a read that would reach or carry a credential; `reason` says why, `route` what serves it | Tell the person; follow the route |

`gitlab::api` and `gitlab::api::get` return GitLab's status and body, a refusal included. A 304 to a write, such as a star on a starred project, says that it was so already. Their `path` is taken in one form only: `/api/v4/`, then each part exactly as `encodeURIComponent` gives it (`team%2Fengine`, `a%20page`, `me%40work`). A letter encoded without need, an encoding in small letters, a line end, an empty part, a trailing `/`, `.` and `..` refuse, so what is checked, and what the person reads, is what GitLab gets. A query string goes in `query`, never behind `?`. A read that GitLab sends on to another address of its own, as it does for a project that was renamed, follows only where that address could have been asked for; a write is never sent on. A release's downloads refuse, since their links lead anywhere. Connect's span and failures record such a path as `/api/v4/<raw path>`, and this worker's wide event names no path at all.

## Permissions

Reads may be called by agents without approval, and so may `gitlab::todo::done`: only the person sees their to-dos, and GitLab's Undo brings one back. So may the changes that run [in the person's own projects](#what-runs-in-the-persons-own-projects), each of which looks first. Starting or stopping a watch writes only this worker's own record and keeps the deployment's default. Every other change asks the person first (above). `gitlab::job::terminal` and the three functions about the account's own sign-in are marked `onBehalf: "administers"`: no agent reaches them, whatever a person allowed. `gitlab::on-config-change` re-reads the settings, `gitlab::on-account-removed` deletes what is kept about a removed account, and the events' polls ask GitLab on the worker's own clock; agents may call none of them. See `iii-permissions.yaml`.

## Observability

Each invocation is one wide event in the engine's logs (`engine::logs::list` with the call's trace id), with the project's path, the number of the merge request, issue, pipeline or job, the account and GitLab's status on it, and for `gitlab::api` the method and the entry of its list; never a title, a text, a branch, a file's path or content, what was searched for, or a variable's name or value. The worker also turns off the SDK's copying of every function's input and output into the engine's traces (`III_DISABLE_TRACE_PAYLOADS`), which here would be files, logs and comments; it sets this itself, whatever the environment says.
