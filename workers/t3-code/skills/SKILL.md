---
name: t3-code
description: >-
  Starts and lists threads in T3 Code, the app that runs coding agents such as Codex and Claude Code in a person's projects. Reach for it when code in one of those projects should be changed or looked into by a coding agent, or to see what its threads are doing.
---

# t3-code

T3 Code runs coding agents in a person's projects, one thread per task. This worker is a client of it: it reads the projects and threads and starts new threads. The thread stays in T3 Code, where the person sees it.

## When to Use

- A task needs a coding agent in one of the person's projects: `t3-code::threads::start` with the project and what to do.
- Something should be known about work under way: `t3-code::threads::list` shows each thread's status and whether it waits for an answer.

## Boundaries

- `t3-code::threads::start` answers once T3 Code has taken the thread. The agent works on after that; look at the thread's `status` later instead of waiting.
- Give a `request_id` when the same request may be sent twice: the second answers the thread the first one started.
- `NoSuchProject` with `found` above 0 means several projects share the name: use a `project_id` from `t3-code::projects::list`.
- `NoModelChosen`: give `provider` and `model` together. The project and the settings have no default.
- `T3Away` says why T3 Code is not connected. `refused` and `no_token` need a person: the token has to be issued anew.

## Functions

- `t3-code::status` — whether T3 Code is connected, since when, and if not, why.
- `t3-code::projects::list` — its projects: id, name, folder and default agent.
- `t3-code::threads::list` — its threads, the last changed first; `project` narrows it to one.
- `t3-code::threads::start` — starts a thread in a project; `worktree` names the branch to give the agent a worktree of its own from.
