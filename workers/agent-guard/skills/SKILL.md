---
name: agent-guard
description: >-
  The agent harness's pre-call hook that denies every agent session the functions on its list, and in mode default_deny every function nobody classified for agents; read its status or its functions to know why an agent's call was refused.
---

# agent-guard

Registers one `on-pre-call` hook with the agent harness for every session and every function, and denies a call whose function matches a glob on its list. It is how an engine keeps agents away from secrets, a shell on the host, the host's files and the engine itself, whatever list of functions a session was started with.

In mode `default_deny` it also refuses every function nobody classified for agents, from the moment its worker registers it: an agent may call a function only when the person classified it, the deployment reviewed it as a read, or a worker the deployment reviewed marks it for agents.

## When to Use

- Checking that agents on this engine are held back: `agent-guard::status` says whether the hook is registered and which globs it denies.
- Understanding why an agent's call failed with "is not for agents on this engine (agent-guard: …)" or "is not open to agents now".
- Seeing which functions wait for the person to classify them: `agent-guard::functions`.

## Boundaries

- It decides nothing for workers or for the console's own pages: only calls an agent makes through the harness pass the hook.
- Agents cannot change its settings or its classifications: `configuration::*` is on its list, and `agent-guard::classify` is refused to agents whatever the list says. A person changes the settings (`deny`, `readOnlyOnly`, `mode` and the rest) in the console, and classifies functions with `agent-guard::classify`.
- An MCP server's tool (`mcp::<server>::<tool>`) is open to agents only when the person named its server in `trustedMcpServers` and the server marks it read-only; otherwise the call fails with "is open only when marked read-only". Use the server's resources, or ask the person. In mode `default_deny` it must also be named as a read, and one named as needing approval needs the person's yes instead of a mark, to the call or for the rest of the chat. The deployment can hold every other tool of a service for the person's yes too, but a named read whose mark is gone stays refused.
- In `default_deny`, the tools of a server in `held_servers` (`agent-guard::status`) ask the person each time, unless another rule decides first.
- A call refused as "not open to agents now" is not an error to work around: tell the person which function you needed and why.
- A read of another chat's files or messages refused with "Open it in that chat or paste it here" is not for retrying under another id: ask the person to paste what you need, or to open it in that chat.
- A call refused with "The approval gate is away" did not run. Try it again after a minute, and tell the person if it stays that way.
- A call refused for reaching its limit ("reached its limit of N calls a minute/day") resets at the time the reason gives; do not retry before then.
- Do not call `agent-guard::pre-call` yourself; the harness does.

## Functions

- `agent-guard::status` — whether the hook is registered, its mode, the globs it denies, the globs open only when marked read-only (`readOnlyOnly`), whether approval-gate stands behind it (`gate`), and how many functions wait to be classified.
- `agent-guard::daily-usage` — Connect alone reads the shared daily counts for the Connections page.
- `agent-guard::functions` — the engine's functions as agents meet them; `only: "unclassified"` (the default) lists what waits for the person. A row with `needs_read_only_mark` opens only while the function is marked read-only at the call.
- `agent-guard::servers::hold` — Connect alone asks for approval of each call to one MCP server's tools.
- `agent-guard::servers::release` — Connect alone takes that hold back.
- `agent-guard::classify` — the person's choice for functions: reads, asks or never. Not for agents.
- `agent-guard::registry::refresh` — reads the engine's functions again; the target of the guard's own observer.
- `agent-guard::pre-call` — the hook target. The harness calls it with a call's function id and namespace, and of its arguments only `session_id` and `attachment_id`.
