---
name: browser-hints
description: >-
  Use when a browser result suggests an installed worker or you need to continue on the website after a suggestion.
---

# browser-hints

## When to Use

When a browser result suggests a worker, use a suggested function if it covers the job. Check its input with `engine::functions::info` if needed. The website remains available under the usual permissions.

## Boundaries

If you continue on the site, use the next `agent_call` description to say “Function missing” or “Worker failed” when accurate. Omit personal details. A hint grants no access and requires no approval of its own.

## Functions

- `browser-hints::on-config-change` — reloads settings on a configuration event. Only the configuration worker should call it.
- `browser-hints::tools` — internal hook for the functions available in this step.
- `browser-hints::reason` — internal pre-call hook. The harness calls it.
- `browser-hints::visit` — internal post-call hook. The harness calls it.
