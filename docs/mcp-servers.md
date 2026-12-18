# Bringing in a remote MCP server

A service that exists as an MCP server comes onto the engine through iii's stock [`mcp-client`](https://github.com/iii-hq/workers/tree/main/mcp-client), not through a worker of ours: its tools become `mcp::<server>::<tool>`, the ids any worker on iii's registry already uses. Nothing is written in this repository for one.

## A worker on the REST API, or the vendor's MCP server

- Where the vendor runs a remote MCP server whose tools cover what is needed, use it through `mcp-client`: one entry per account, no worker of ours.
- Write a worker on the REST API only for what that server lacks: operations it does not have, answers that must be shaped or stripped of secrets, a sign-in `mcp-client` cannot carry, or accounts the server cannot keep apart. Its README says which.
- The two may run side by side; a worker never re-implements on REST what the server offers, and is checked again when the vendor adds tools.

## Steps

1. **One entry per account.** In `mcp-client`'s configuration entry, add the server under a name `<service>-<account>`, such as `notes-work`: lowercase letters, digits and dashes, starting with a letter or digit, 24 characters at most (`^[a-z0-9][a-z0-9-]{0,23}$`, `mcp-client`'s own rule, which the door's `mcp::<server>` address follows too). A second account of the same service is a second entry. Its functions are `mcp::notes-work::<tool>`.
2. **Its sign-in.** A server that signs people in: `"auth": {"type": "oauth"}`, and the person presses the server's Connect button, which starts `mcp-client::login::start` and sends the browser to the server; with `III_MCP_CLIENT_PUBLIC_URL` set in its environment (`mcp-client` 0.2.5 or later, iii-hq/workers#2113) to the origin the person's browser reaches the http worker at, the browser comes back to the engine and nothing is pasted. `mcp-client` keeps that sign-in and renews it. A server that takes a token or key the person already keeps: `"auth": {"type": "bearer", "token": "secret://NAME"}`, the secret shared with `mcp-client`; it connects with no click, and a changed secret reconnects it. A server without sign-in needs no `auth`.
3. **Approve it:** `mcp-client::servers::approve`. Nothing connects before.
4. **Decide what agents may call without asking**, in the deployment's approval policy: the tools the server marks read-only, usually, and nothing that writes.
5. **Its views, if it has any.** MCP Apps views (a tool whose `_meta.ui` names a `ui://` resource) need `mcp-client` to keep them; iii merged that as iii-hq/workers#2108, so a release after 0.2.2 keeps them, see [upstream.md](upstream.md#mcp-client-keep-mcp-apps-views-and-typed-results). With it, open the server in [`mcp-apps`](../workers/mcp-apps/README.md#mcp-servers-through-mcp-client) (`openServers`) and point an MCP host at `/mcp/mcp::<server>`. Without it the tools work and the views do not show.

Results are cut at 120 KiB and calls at 120 seconds by `mcp-client`; it lists a server's tools again when the server says they changed.
