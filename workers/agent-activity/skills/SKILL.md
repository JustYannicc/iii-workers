---
name: agent-activity
description: List agent outcomes, failures and outstanding waits when summarizing a bounded interval.
---

# agent-activity

Use the source ids and evidence references to distinguish session outcomes, outstanding requests and GitHub checks. Agent-guard denies this cross-session function by default.

## When to Use

- Summarize observed activity between two times.
- Separate requests for a person from waits on another agent or checks.

## Boundaries

- Inspect coverage for every source. An empty partial or unknown result cannot establish inactivity.
- Session updates and outstanding waits are snapshots. T3 coverage is unknown.
- A pull request's author identifies the opener only.

## Functions

- `agent-activity::list` — Supply inclusive `from` and exclusive `to` in Unix milliseconds. On `SettingsNotReady`, retry after settings load. On `InvalidWindow`, correct the order or split the interval at the configured limit.
