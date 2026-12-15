---
name: agent-guard
description: >-
  The agent harness's pre-call hook that denies every agent session the functions on its list; read its status to know whether agents are being held back.
---

# agent-guard

Registers one `on-pre-call` hook with the agent harness for every session and every function, and denies a call whose function matches a glob on its list. It is how an engine keeps agents away from secrets, a shell on the host, the host's files and the engine itself, whatever list of functions a session was started with.

## When to Use

- Checking that agents on this engine are held back: `agent-guard::status` says whether the hook is registered and which globs it denies.
- Understanding why an agent's call failed with "is not for agents on this engine (agent-guard: …)".

## Boundaries

- It decides nothing for workers or for the console's own pages: only calls an agent makes through the harness pass the hook.
- Agents cannot change its lists: `configuration::*` is on it. A person changes the settings `deny` and `readOnlyOnly` in the console or with `configuration::set`.
- An MCP server's tool (`mcp::<server>::<tool>`) is open to agents only when its server marks it read-only; otherwise the call fails with "is open only when marked read-only". Use the server's read tools, or ask the person.
- Do not call `agent-guard::pre-call` yourself; the harness does.

## Functions

- `agent-guard::status` — whether the hook is registered, the globs it denies, and the globs open only when marked read-only (`readOnlyOnly`).
- `agent-guard::pre-call` — the hook target. The harness calls it with a call's function id and namespace.
