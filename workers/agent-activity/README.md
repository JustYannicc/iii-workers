# agent-activity

List agent session outcomes, outstanding waits and activity on pull requests opened by configured agents. The answer contains timestamps, outcomes and evidence references. It has no conversation text, arguments, pull request bodies or failure messages.

## Install

```sh
iii call compose::add worker=agent-activity
```

Install iii's session-manager, harness and approval-gate for session activity. GitHub activity needs the stock github worker with access to the configured repositories. An unavailable source has its own coverage entry.

## Quickstart

```sh
end=$(date +%s)
iii call agent-activity::list from=$(((end - 3600) * 1000)) to=$((end * 1000))
```

Check `coverage` even when `items` is empty. A session updated twice has only its latest status and update time. An approved call can remain in the pending list until it resumes. The worker skips it as soon as it is marked approved.

## Configuration

| Setting | Default | Meaning |
| --- | --- | --- |
| `maximumHours` | 24 | Longest accepted interval, from 1 to 168 hours |
| `github` | `[]` | Up to four pairs of `repo` (owner/repository) and `author` (dedicated agent login) |

A shared login cannot distinguish a person's work from an agent's. Leave GitHub disabled unless a login identifies an agent.

## Functions

`agent-activity::list` accepts Unix milliseconds from `from` inclusive to `to` exclusive. Until the worker loads its settings, calls fail with `SettingsNotReady`. Empty, reversed or overlong intervals fail with `InvalidWindow`. Items sort by time and stable id. Each carries its source, kind, outcome, time (`at`) and evidence. An outstanding wait names `person`, `agent` or `checks` in `waiting_on`.

| Source | Evidence and time |
| --- | --- |
| Sessions | `session::list` gives the session id and last update. A session marked done can still be waiting. Explicit waits take precedence over a finished or running status in the same window. Idle sessions are omitted. |
| Approvals and questions | `approval::list-pending` and `harness::ask::list` give the session, turn and call or question id. The time is when the outstanding request began. An expired blocking question still needs an answer. |
| Children | `harness::observers::list` gives the parent, observer and child ids. An unfired, unexpired one-shot report for all child outcomes counts from its creation. Failure-only notifications do not count. |
| GitHub | `github::pr::list` supplies the opener and creation time. `github::pr::view` supplies merge time. The merger is unknown. `github::pr::checks` supplies pending start times and failure or cancellation times on open pull requests. Checks on the same pull request with the same bucket and timestamp share one item. Its `check_count` gives the number of checks observed in that group. Links point to the pull request or its checks. |

`finished` describes the session status at its latest update. A title edit can move that timestamp after the agent finished. If a child wait began just before the interval, it falls outside the window and a later `done` update can appear as `finished` while the parent still waits.

Each coverage entry has a source, status and reason. Current snapshots are always partial. Sessions and approvals each stop after four pages of 25. Open and expired questions each get two pages of 50. Child reports cover at most 25 recent sessions. Each observer or check response contributes at most 100 rows. A cut marks the source partial with `row_limit`, so counts can be low. GitHub search takes up to ten results per pair and cannot establish complete history. Broken pages, unavailable sources and missing details reduce coverage. T3 always reports unknown and is never queried.

## Permissions

Agent-guard denies `agent-activity::list` by default because it includes other sessions' pending approvals. A trusted briefing worker calls the function and gives the agent only the summary. A deployment that overrides the guard's deny list must include this function in its own list to keep that restriction.

## What calling this can cause

The function leaves the work it reports on unchanged and sends no notifications. Stock workers can have these side effects.

- After the state worker restarts, `harness::ask::list` and `harness::observers::list` can reclaim a private state namespace.
- GitHub stays off until configured. When the GitHub worker resolves a referenced token, the secrets worker records the resolution time and caller.
- When observed, a GitHub call emits `github::on-called` with a preview that can include pull request titles, small bodies and check names. The stock live Git graph reacts by running `git log`.
