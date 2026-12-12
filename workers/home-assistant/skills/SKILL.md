---
name: home-assistant
description: >-
  Connects a Home Assistant instance to the home layer as one of its backends. Agents do not call it: to read or control the home, use the home worker's functions (home::states::list, home::actions::call, …).
---

# home-assistant

This worker is a backend of the `home` layer. It keeps a connection to Home Assistant open and serves the layer's provider operations, internal functions under `home-assistant::home::…` that the layer finds by id and calls after it has judged a call against its rules. It reports every state change in Home Assistant to the layer, which raises `home::on-change`. In the layer, Home Assistant's ids appear as `home-assistant:<id>`, such as `home-assistant:light.ceiling`.

## When to Use

- Never directly: read and control the home through `home::…` (`home::states::list`, `home::actions::call`, `home::media::play`).
- `home::backends::list` shows whether this backend is connected and, when it is not, why: `needs_connect_account` until Connect offers an account for Home Assistant, else an unreachable host or a refused token.

## Boundaries

- Every function here is denied to agents, and `act` and `reach` refuse every caller but the `home` layer themselves: `act` runs any action, a lock's included, with none of the layer's checks.
- Home Assistant's address and token belong to a Connect account; the worker reads no secret and no setting changes the address. Until Connect offers that account, every call fails with `BackendFailed` code `needs_connect_account`.
- It does not add devices or change Home Assistant's configuration; do that in Home Assistant.

## Functions

None for agents. The home layer calls the provider operations (`home-assistant::home::info`, `home-assistant::home::reach`, `home-assistant::home::act` and the reads); they are internal and denied to agents.
