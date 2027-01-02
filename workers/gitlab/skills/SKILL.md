---
name: gitlab
description: >-
  Works in a person's GitLab, on gitlab.com or a company's own instance: merge requests (read, review, comment, approve, merge), pipelines and jobs with their logs, issues, repository files and history, search, and other GitLab API calls. Use it when a person asks about a merge request, a failed pipeline, an issue or code in GitLab.
---

# gitlab

This worker turns GitLab into functions, as iii's `github` worker does for GitHub, with the same shape of names: `gitlab::mr::*` where `github` has `pr`, `gitlab::pipeline::*` and `gitlab::job::*` where it has `run`. Each function acts as one GitLab account that a person connected through `connect`; the worker itself holds no token. Every GitLab instance is its own address, so one person may have an account on gitlab.com and another on their employer's GitLab, each with its own name, such as `personal` and `work`. Every function takes that name as `account`, and uses the default account when it is left out; `gitlab::linked-items::read` and `gitlab::linked-items::find` take a `host` instead.

It needs `connect` running on the same engine, with at least one connected account.

## When to Use

- A person asks what needs their attention: `gitlab::todo::list` first, then `gitlab::mr::list` (`reviewer` with their username for reviews) and `gitlab::issue::list`.
- Something should happen when a merge request or an issue of theirs changes, or their pipeline finishes: observe the event ([Observing events](#observing-events)).
- For the newest issue comments, use `gitlab::issue::notes` with `activity_filter: only_comments` and `sort: desc`. Use `only_activity` for system notes. By default both kinds appear oldest first.
- For recent activity on merge requests or issues, use `order_by: updated_at` and `sort: desc`. The default puts newly created items first.
- A person wants a file shown in an issue or comment: `gitlab::upload::create`, then put its `markdown` in the text.
- A person wants a file changed without a checkout: `gitlab::repo::commit` on a new branch (`start_branch`), then `gitlab::mr::create`.
- A person wants to be told when one merge request, issue or pipeline needs them or is done: `gitlab::mr::watch`, `gitlab::issue::watch` or `gitlab::pipeline::watch`, as in [Observing events](#observing-events).
- A function fails with `NotOffered`: tell the person what its `route` says; do not retry.
- A person asks about one merge request: `gitlab::mr::view` for its state, whether it can merge, its pipeline and approvals; `gitlab::mr::diff` for the change; `gitlab::mr::commits` for its commits; `gitlab::mr::discussions` for review threads.
- You need how many merge requests or issues stand at once: `gitlab::linked-items::read` with each one's `host`, `scope` (project path) and `key` (number).
- A person wants a review left: `gitlab::mr::comment` with `path` and `line` (added), `old_line` (removed) or both (unchanged) for a comment on the diff, always with the `sha` and `version` that `gitlab::mr::diff` gave; `gitlab::mr::reply` to answer or resolve a thread, `gitlab::mr::approve`. Several comments, or comments and an approval, go as one with `gitlab::mr::review`: name each line in `on` (`path`, `new_line` or `old_line`, `head_sha`, `version`). It can outlast your call: after a timeout read `gitlab::mr::discussions` before sending it again.
- A comment on a line fails with `LineNotPlaced`: nothing was posted. Read `gitlab::mr::diff` again, find the line there and send it with the new `sha` and `version`; do not leave them out to get it through. In an answer, another `sha` than you gave means GitLab moved the comment to the newest diff, where `note.position` has its line; `outdated: true` means it stayed on the diff you read; `placed: false` means it is posted, but not on that line: say so. After an error of GitLab's own, or none at all, the reason says whether a comment with this text is there: look whether it is yours before sending it again.
- A person wants a merge request merged or approved: always give `gitlab::mr::merge` and `gitlab::mr::approve` the `sha` that was read (`gitlab::mr::diff` or `gitlab::mr::view` gives it). Without it, whatever was pushed last goes in. `gitlab::mr::merge` also takes `checks`, `may_rebase`, `deploys_to` and `ci_off`, each as `gitlab::mr::view` answers it, left out where it does; look again when it fails with `other_checks`, `may_rebase` or `other_deploys`. If either refuses because the head moved, read what came since and ask the person again; do not send the new `sha` by yourself. Say it is merged only when the answer's `merged` is true: otherwise `why_not` says whether it is set to merge by itself. An approval refused although the head is the same means the diff changed under it: read `gitlab::mr::diff`, ask the person, then approve without `sha`.
- A pipeline failed: `gitlab::pipeline::view` names the failed job; `gitlab::job::log` shows the end of its log; `gitlab::job::retry` or `gitlab::pipeline::retry` runs it again.
- A person asks what a file says or what changed: `gitlab::repo::read`, `gitlab::repo::tree`, `gitlab::commit::list`, `gitlab::repo::compare`.
- A person asks where something is in code: `gitlab::search::code` within a project works on every GitLab; across GitLab only where the instance has advanced search.
- No function covers it (wikis, labels, milestones, releases, snippets, environments, packages): `gitlab::api::get` reads any REST endpoint, and `gitlab::api` sends one REST write.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can sign in.

## Boundaries

- It does not run `git`: no clone or local checkout. Read files with `gitlab::repo::read` or `gitlab::repo::archive`; change them with `gitlab::repo::commit`, each path one file: it refuses a folder, and a path below a file, with status 400, and so does `-any`.
- Its events cover what is the account's own (opened, assigned, to review, started by it), not all that happens in a project; read `gitlab::todo::list` for mentions and `gitlab::event::list` for a project's activity.
- Credentials (runner, trigger, deploy and access tokens, OAuth application secrets) and every CI/CD variable's value come back as `[withheld]`, even through `gitlab::api::get`; everything else, files included, comes back as it is. No function reads secure files, Terraform state or the support PIN.
- In the person's own project (private, in their own namespace, no fork, nobody else in it or invited, no integration, webhook or push mirror) the functions under "Runs in the person's own" below run without asking. Call them first, wherever the project is. A `ServiceRefused` with status 403 that names the function ending in `-any` means nothing was done: call that one with the same input, and the person is asked. If it is not offered to you, tell the person that nobody can be asked from here.
- They also refuse what may reach others or start something there: an `@` in a text, somebody else assigned or taken off, an issue somebody else opened, a new issue without a description, `confidential` on an issue's edit, closing a merge request, `remove_source_branch: true`, a merge without `sha`, one set for later, one whose checks have not passed, one of somebody else's or that closes an issue of somebody else's, one GitLab may rebase first, one that stops an environment, one where the project has a template for the message, a commit to the default branch or with a YAML file, a rebase of the default branch, and a merge, approval, edit, answer, commit, branch or rebase while a merge request is set to merge by itself.
- What can start a pipeline (a commit, a branch, a merge, a rebase, a new merge request, a new title, target or state of one) runs only where none can: CI/CD is off in the project, or it has no configuration and no pipeline ever ran, and there is no fork, no deploy key, no active deploy token and no agent for Kubernetes. Otherwise it refuses in the same way. A retry and a cancel always ask.
- A failure that says "the comment was sent" means only the rest failed: call again without the comment. `NotDone` says by its `code` what became of a change: after `half_done`, `timeout` or `unavailable` look before sending anything again; after `changed` or `head_moved` read it again and ask the person. To add or take off one person, use `add_` and `remove_` on an edit, never the whole list.
- Every other change but `gitlab::todo::done` asks the person first, and runs once for exactly the call they approved. Name things as they are now, or it fails with `NotWhatWasApproved`: `project` by full path (never a number), `title_now`, `into`, `name` and `ref`, people by username (a member by id, full name and role too), a milestone by title. A merge says `remove_source_branch` either way. In a project with other people, merging asks.
- A text with a line such as `/merge` or `/assign` is refused, since GitLab would carry it out: call the function the message names. In a fenced block of code it passes.
- `gitlab::api` takes only the everyday writes its README lists (wikis, labels, milestones, boards, badges, releases, tags, snippets, environments, packages, schedules, switching feature flags, reactions, time, links, drafts, comments). Its message says what is wrong: a field to leave out, another function to use, or that a person does it in GitLab. Name each number in the path in `now`, such as `{"milestone": "Q3"}`. A group's label is changed under the group, never through a project.
- Every field of a call that asks shows in the person's line. One with more than fits, or with a field the function does not take, is refused: send less at once. `gitlab::repo::commit-any` and `gitlab::mr::review-any` may hold more, but run only when the person allowed it where the whole call is shown (`not_shown_in_full` means they did not). One above 95,000 characters, about 28 for each file beside its path and content, is refused: split it. One with what looks like a credential, `token = createToken(…)` too, nobody can allow: the person pushes that with git. `gitlab::repo::commit` has none of these limits.
- There is no GraphQL. A read that would reach or carry a credential is refused: a person sets secrets in GitLab.
- Write the `path` of `gitlab::api` and `gitlab::api::get` as `encodeURIComponent` gives each part (`team%2Fengine`, `a%20page`), and nothing encoded that need not be. A query goes in `query`.
- A job log or download above 10 MB fails with `NotOffered`, naming connect's setting; `lines` only cuts what was read. `blanked: true` on a file: something in it was changed on the way, so it is not byte for byte GitLab's. Tell the person, and never upload it in place of the original.
- A masked CI/CD variable cannot be set and no variable's value can be read: secrets never pass through a function.
- Pass a numeric `next_page` back as `page`, keeping `per_page`, filters and ordering unchanged. Follow the next page GitLab names. If GitLab names no next page, read on after a full page and stop at null. The extra request can return an empty page. If an older worker omits the field, report that the list may be incomplete.
- A full page at the largest safe page number (9,007,199,254,740,991) fails with `UnexpectedAnswer`. Stop and narrow the query.
- If a nonempty page repeats the previous page's IDs in the same order, stop before adding it and report an incomplete list. Compare stable keys such as file paths when there are no IDs. The worker sees only one page per list call.
- Only `gitlab::mr::view` gives `changes_count` when available. Keep the trailing `+` on a capped count; a missing count is not zero.
- If a file has `too_large` or `collapsed` set to true, report its `diff` as incomplete, even if it is empty.
- To read, a project or group goes by full path (`group/subgroup/project`) or numeric id; merge requests and issues by their number in the project (`!12` is `iid: 12`).
- GitHub is iii's `github` worker, not this one.

## Functions

- `gitlab::user::view` — who the connected account is; `gitlab::repo::list`, `gitlab::repo::view` — the account's projects, a group's, or those matching a search; one project; `gitlab::relay::open`, `gitlab::relay::close` — not for agents: they answer the `ide` worker alone, which clones a project with the account once the person asked for it.
- `gitlab::project::create` — a private, empty project in the person's own namespace, without asking. `gitlab::project::create-in-group`, `gitlab::project::unarchive` — one in a group; bring an archived one back: both ask. `gitlab::project::change-address` — its path, which breaks what others have by it; `gitlab::project::change-merging` — how it merges; `gitlab::project::change-features` — who can use its issues, wiki, CI/CD, website and other parts: all ask. `gitlab::project::delete`, `gitlab::project::restore` — mark one for deletion, bring it back while GitLab keeps it: both ask. Tell the person `address_now`, and that it is done only when `marked` is true.
- `gitlab::repo::tree`, `gitlab::repo::read` — files and folders at a path, or all of them below it; one file, as text or base64.
- `gitlab::repo::compare`, `gitlab::branch::list` — the commits and diff between two refs; branches with their last commit.
- `gitlab::commit::list`, `gitlab::commit::view` — history, and one commit with its diff.
- `gitlab::mr::list`, `gitlab::mr::view` — merge requests, and one with its pipeline and approvals.
- `gitlab::mr::diff`, `gitlab::mr::commits`, `gitlab::mr::discussions` — its changes, its commits, and its comments and threads.
- `gitlab::mr::create`, `gitlab::mr::edit`, `gitlab::mr::merge` — open, change or close, and merge one.
- `gitlab::mr::approve`, `gitlab::mr::comment`, `gitlab::mr::reply`, `gitlab::mr::review` — approve, or take the approval back; comment, on a line or in general; answer or resolve a thread; several comments and an approval as one.
- `gitlab::mr::rebase`, `gitlab::mr::stop-auto-merge` — put it onto its target branch as that is now; stop it from merging by itself. `gitlab::comment::edit`, `gitlab::comment::delete` — the account's own comments, with `was`, the text that was read; deleting one asks.
- `gitlab::issue::list`, `gitlab::issue::view`, `gitlab::issue::notes` — issues, one issue, its comments.
- `gitlab::issue::create`, `gitlab::issue::edit`, `gitlab::issue::close`, `gitlab::issue::comment` — open, change, close and comment.
- `gitlab::linked-items::read` — How many merge requests and issues stand at once, by host, project path and number. One in `unread` could not be read this time: ask again later. One in `refused` was never asked about, and its `message` says what to change. One in no list is gone, or no account may see it. `gitlab::linked-items::find` — the merge requests of a branch, each with its newest commit.
- `gitlab::items::sources`, `gitlab::items::list`, `gitlab::items::read`, `gitlab::items::files`, `gitlab::items::file`, `gitlab::items::choices` — for a page that shows merge requests and issues over every connected GitLab: which accounts, one list over any projects, one item whole with what can be done with it, its files, one file, names to choose from. For your own work take the functions above. `gitlab::items::change` carries out a person's own click there, and `gitlab::items::clicks` says what was changed that way: only iii's console may call them.
- `gitlab::pipeline::list`, `gitlab::pipeline::view` — a project's or merge request's pipelines, and one with its jobs.
- `gitlab::pipeline::run`, `gitlab::pipeline::retry`, `gitlab::pipeline::cancel` — start, retry or cancel one.
- `gitlab::job::view`, `gitlab::job::log`, `gitlab::job::artifact`, `gitlab::job::latest-artifacts` — a job, the end of its log, a file from its artifacts by its number, or by a branch and the job's name (without `path` all as one zip); `gitlab::job::retry`, `gitlab::job::cancel`, `gitlab::job::play` — run it again, cancel it, or start a manual one.
- `gitlab::release::list`, `gitlab::release::view` — releases and their notes.
- `gitlab::search::code`, `gitlab::search::issues`, `gitlab::search::mrs`, `gitlab::search::repos`, `gitlab::search::commits` — search across GitLab, a group or a project.
- `gitlab::repo::commit`, `gitlab::branch::create`, `gitlab::branch::delete` — commit file changes without a clone; make a branch, or delete one for good. `gitlab::branch::rules` — what protects one; `gitlab::branch::protect`, `gitlab::branch::change-protection`, `gitlab::branch::unprotect` — who may push and merge; the last two always ask. Read the rules first, hand on what they say, and tell the person when `has_branches` is false: the pattern matches nothing today. It is done only when `protected` or `changed` is true.
- `gitlab::file::download` — a package's file, an upload, an LFS file, an avatar, or one report of a job; `gitlab::export::download` — the finished export of a project or group, the whole of it with people's names and addresses; `gitlab::upload::create` — attach a file; returns the Markdown that shows it; `gitlab::repo::archive`, `gitlab::job::artifacts` — a repository or a job's artifacts as one archive.
- `gitlab::todo::list`, `gitlab::todo::done`, `gitlab::event::list` — the account's to-dos; mark one done, without asking; the account's or a project's activity.
- `gitlab::member::list` — who is in a project, or the username behind a part of a name; when several fit, ask the person whom they mean. `gitlab::member::view`, `gitlab::member::add`, `gitlab::member::update`, `gitlab::member::remove` — one person in a project: their role and what a group gives them; let them in, change the role or its end, take them out. Read `view` first: a change takes what it says. Say it is done only when `added` or `changed` is true. Without a username: `gitlab::invitation::create`, `gitlab::invitation::delete` by mail address: `outcome` says what became of it. Who asked to get in: `gitlab::access-request::approve`, `gitlab::access-request::deny`.
- `gitlab::variable::list`, `gitlab::variable::set`, `gitlab::variable::delete` — CI/CD variables, never their values; set only one that is not a secret.
- `gitlab::on-merge-request-changed`, `gitlab::on-issue-changed`, `gitlab::on-pipeline-finished`, `gitlab::items::on-change` — events: a merge request or an issue of the account's that changed, a pipeline of its that finished; for a page, the ids of items to read again.
- `gitlab::mr::watch`, `gitlab::mr::unwatch`, `gitlab::mr::watch-status`, `gitlab::issue::watch`, `gitlab::issue::unwatch`, `gitlab::issue::watch-status`, `gitlab::pipeline::watch`, `gitlab::pipeline::unwatch`, `gitlab::pipeline::watch-status` — follow one of them for this chat until it is done, stop, or say how it stands; observe `gitlab::mr::on-event`, `gitlab::issue::on-event` or `gitlab::pipeline::on-event`, never call them.
- `gitlab::job::terminal`, `gitlab::token::create` — refuse with `NotOffered`, saying why; `gitlab::user::password`, `gitlab::user::two-factor`, `gitlab::user::sign-in` — always refuse with `NotPossible`: only the person changes the account itself.
- `gitlab::api::get`, `gitlab::api` — what no other function covers: any REST read but secrets and files that are no text, and one everyday REST write, once approved.
- Runs in the person's own: `gitlab::project::edit` (name, description, topics that exist), `gitlab::project::archive`, `gitlab::branch::protect`, `gitlab::mr::create`, `gitlab::mr::edit`, `gitlab::mr::merge`, `gitlab::mr::approve`, `gitlab::mr::comment`, `gitlab::mr::reply`, `gitlab::mr::review`, `gitlab::mr::rebase`, `gitlab::mr::stop-auto-merge`, `gitlab::comment::edit`, `gitlab::issue::create`, `gitlab::issue::edit`, `gitlab::issue::close`, `gitlab::issue::comment`, `gitlab::repo::commit`, `gitlab::branch::create`.
- The same in any project, once approved: `gitlab::project::edit-any`, `gitlab::project::archive-any`, `gitlab::branch::protect-any`, `gitlab::mr::create-any`, `gitlab::mr::edit-any`, `gitlab::mr::merge-any`, `gitlab::mr::approve-any`, `gitlab::mr::comment-any`, `gitlab::mr::reply-any`, `gitlab::mr::review-any`, `gitlab::mr::rebase-any`, `gitlab::mr::stop-auto-merge-any`, `gitlab::comment::edit-any`, `gitlab::issue::create-any`, `gitlab::issue::edit-any`, `gitlab::issue::close-any`, `gitlab::issue::comment-any`, `gitlab::repo::commit-any`, `gitlab::branch::create-any`.

Do not call `gitlab::on-config-change`: the engine calls it when the settings change.

## Observing events

Observe these rather than polling a list. Each is called once per change, up to `pollSeconds` (60) after it, in any project, and carries ids, never a title or text:

- `gitlab::on-merge-request-changed`: a merge request the account opened, is assigned or reviews; `kind` is `created`, `changed`, `merged` or `closed`. Read it with `gitlab::mr::view`.
- `gitlab::on-issue-changed`: an issue it opened or is assigned; `created`, `changed`, `closed` or `reopened`. Read it with `gitlab::issue::view`, and keep what is `confidential` private.
- `gitlab::on-pipeline-finished`: a pipeline it started; `succeeded`, `failed` or `canceled`. Read it with `gitlab::pipeline::view`. Needs GitLab 19.3.

One can come twice: act once per `event_id`. `by_account` is true when the account did it itself, and missing when GitLab does not say. A subscriber that was away while others observed misses what they got.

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

To follow one merge request, issue or pipeline ("tell me when this is merged"), use its watch, here for a merge request; `gitlab::issue::watch` and `gitlab::pipeline::watch` go the same way. What the calls take and say is in their live descriptions; the order matters. Observe `gitlab::mr::on-event` first, with the filter `input.watch_id` on an id you make up, or a change right after the start is lost. Then call `gitlab::mr::watch` with the same `watch_id`; if it fails, nothing was started: remove the observer. When you are notified, act on each of `items` you have not seen. They never have words: read a comment with `gitlab::mr::discussions` or `gitlab::issue::notes`, a failed pipeline with `gitlab::pipeline::view`. Unless `final_event` is true, observe again the same way before your turn ends, then call `gitlab::mr::watch-status`: if the watch has ended meanwhile, act on what is in `untold`. After `no_observer` you were away too long: call `watch` again with the same `watch_id`, and skip what it names once more. Call it after changing the thing yourself too, so your own change does not come back as an event.
