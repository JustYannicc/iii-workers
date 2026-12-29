---
name: pools
description: >-
  Serves team model traffic for Account Pools behind the ordinary Gateway, on a private socket. Its only iii function is a status read the Gateway polls; agents have no use for it.
---

# pools

The managed side of Account Pools. The ordinary Gateway relays a team installation's model requests, unchanged, to this worker's private Unix socket. Here each request is verified with Access, admitted against the pool's quotas, routed to an account through CLIProxyAPI and metered into Ledger under the requester's team. Nothing about a request (key, body, identity, model) crosses iii.

## When to Use

- Never from an agent. The ordinary Gateway calls `pools::status` to decide whether to hand requests over.

## Boundaries

- It serves no public listener. Team model traffic reaches it only through the Gateway's relay.
- `pools::status` answers readiness only, as a closed reason. It can veto traffic, never admit it.

## Functions

- `pools::status` — whether the worker would admit team traffic now, and if not, why (`starting`, `access_unavailable`, `ledger_unavailable`, `busy`, `draining`, `stopped`).
