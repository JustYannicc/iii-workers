# agent-activity

What the agents did in a stretch of time: one item for each chat that worked in it, with its title, its agent and how it stood at the end, beside what waits on the person and the pull requests of configured agents. The answer holds titles, times, outcomes and ids. It has no message, question, argument or failure text.

## Install

```sh
iii call compose::add worker=agent-activity
```

It needs iii's harness, session-manager and state. Held calls come with approval-gate, pull requests with the stock github worker and access to the configured repositories. Every source has its own coverage entry, so one that is away costs only its own part.

## Quickstart

```sh
iii call agent-activity::list from=2026-01-30T00:00:00+01:00 to=2026-01-31T00:00:00+01:00
```

Look at `coverage` before saying that something did not happen.

## Configuration

| Setting | Default | Meaning |
| --- | --- | --- |
| `maximumHours` | 48 | Longest accepted interval, from 1 to 168 hours |
| `github` | `[]` | Up to four pairs of `repo` (owner/repository) and `author` (dedicated agent login) |

A shared login cannot tell a person's work from an agent's. Leave GitHub off unless a login belongs to an agent.

## Functions

`agent-activity::list` takes two ISO 8601 times that name their zone: `from` is in the stretch, `to` is not. Until the worker has its settings, calls fail with `SettingsNotReady`. A time without a zone, and an empty, reversed or overlong stretch, fail with `InvalidWindow`. Items sort by time and id, with times in UTC.

| Source | What it gives |
| --- | --- |
| `chats` | One item per main chat of any harness, whatever happened in it afterwards. `turns` counts the turns that ran in the stretch, those over its edges too, and `outcome` says how the chat stood at its end: `running`, `finished`, `failed`, `stopped`, `asked` (the turn ended on a question) or `continues` (a helper or an observer goes on). Sub-agents, side chats, test chats (iii's kind `e2e`) and chats deleted since are left out. |
| `waiting` | What waits on the person now and began before the stretch ended, from `harness::needs-you::list`: `waiting_for` says what kind it is, such as `question`, `permission` or `approval`. It says nothing of what waited then and is answered by now. |
| `github` | Pull requests a configured agent opened, their merges, and checks that failed or are pending on the open ones. `github::pr::list` gives ten per pair. The merger is unknown. Checks of one pull request with the same state and time share an item, with their number in `check_count`. |

iii's chat list knows each chat's latest state only. So the worker observes `harness::on-turn-started` and `harness::on-turn-completed` and notes each as it happens. `agent-activity::on-turn` is where they arrive. It acts only on the engine's delivery to those two observers.

### Coverage of `chats`

| Status and reason | Meaning |
| --- | --- |
| `complete`, `recorded` | The worker listened the whole time and the day before. |
| `partial`, `not_recorded_yet` | The stretch begins less than a day after the worker first ran, or more than eight days ago. The day before it is needed to know what was running. |
| `partial`, `interrupted` | For some of it, or of the day before, the worker was away or could not write. `gaps` says when. Each is up to two minutes longer than the break itself. A turn whose end fell into one stays `running` until the chat's next turn. |
| `partial`, `row_limit` or `page_limit` | More than 2,000 starts and ends in an hour, or more than 1,000 chats changed since. |
| `partial`, `snapshot_only` | The state worker did not answer, so only the latest states are known. |
| `unknown`, `unavailable` | iii's chat list did not answer. Nothing else tells a chat from a sub-agent, so none is named. |

Wherever it is partial, a chat without a note is given by its latest state in iii's list. Such a chat can stand at the wrong time when its title changed, and one that went on afterwards can be missing. Turns that end in the moments the harness itself restarts, and turns that began more than a day before the stretch and outlast it, can be missing without a mark.

## What it keeps

One record per hour in a private scope of iii's state worker: for each start and end of a turn the chat id, turn id, time and outcome. No title and no text. Records are removed when they are nine to ten days old. A second small record says when the worker listened, and is written once a minute.

## Permissions

Agent-guard denies `agent-activity::list` to agents by default, because it names every chat. A deployment that lets a person ask for it in a chat takes it off the deny list and puts it in agent-guard's `personTurns`, so that only a turn which goes back to the person may call it. The titles then go to the model of the chat that asks. This worker sends nothing to a model and nothing out of the engine.

## What calling this can cause

The function leaves the work it reports on unchanged and sends no notifications. Stock workers can have these side effects.

- GitHub stays off until configured. When the GitHub worker resolves a referenced token, the secrets worker records the resolution time and caller.
- When observed, a GitHub call emits `github::on-called` with a preview that can include pull request titles, small bodies and check names. The stock live Git graph reacts by running `git log`.
