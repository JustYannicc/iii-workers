---
name: mcp-access
description: Read DNS records or check the signed-in identity on a Cloudflare account the person has granted to agents.
---

# mcp-access

Read a managed MCP account through the person's grant on the Connections page.

## When to Use

Use `whoami` to check the signed-in identity or `dns_records` to read DNS records. Use the exact managed server name for the requested account.

## Boundaries

- Use only reviewed, model-visible reads through this worker. Stop on `NotAReviewedRead`, `NotMarkedReadOnly` or `ToolRefused`.
- On `NoGrant`, ask the person to let agents use this account on the Connections page. On `NotSignedIn`, ask them to sign in. On `AccountChanged`, ask them to grant access again.
- On `InvalidEntry`, ask the person to check the account entry. On `NotOwner`, ask the operator to check the broker's access. On `Unavailable`, try again later.

## Functions

- `mcp-access::read` — Give `server`, `tool` and the tool's `arguments` object, empty for `whoami`. Read the response from `result`.
