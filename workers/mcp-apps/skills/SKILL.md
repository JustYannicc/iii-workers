---
name: mcp-apps
description: >-
  The MCP address of each app on this engine, POST /mcp/<worker> on the http worker: an MCP host connected there gets the app's functions that have a view as tools and draws their views. Use it when a person wants an app's views in an MCP host such as Claude; agents on the engine call the app's functions directly.
---

# mcp-apps

`mcp-apps` (the door) gives every app on the engine an MCP address of its own, `/mcp/<worker name>` on iii's `http` worker. An MCP host connected to that address is offered the app's functions that have a view as tools, and draws each view (an MCP App) beside the tool's result. It exists because iii's own `mcp-server` cannot carry views.

An MCP server that iii's `mcp-client` connects gets an address the same way, `/mcp/mcp::<server>`, once a person has opened it in the door's `openServers`: its tools under their own names and its views, as the server itself offered them.

One address per app or server is the security boundary: a view can call only the server that showed it, so it reaches only its own app's functions, and of those only the read-only and the view-only ones. Nobody at the door is proven, so every call through it is an agent's: `agent-guard` and then `approval-gate`'s probe decide each tool call and each view read before it runs. The door never asks a person: a call the gate wants a person to approve is refused, to be made where the agent harness runs. A function only its worker and console page call (`callers: "app"`), whose answer is a credential, or that needs a person's approval of each call (`on_behalf` `spends`, `sends`, `acts_physically`, `deletes_for_good`, `administers`) is never offered.

## When to Use

- Showing an app's view in an MCP host: give the host the app's address.
- Showing an MCP server's views (one connected through `mcp-client`): open it in `openServers`, then give the host `/mcp/mcp::<server>`.
- Checking that a worker's view is offered: send `tools/list` and `resources/list` to its address.
- Finding why a function with a view is missing from an address: the request's wide event lists what was left out (`door.left`).

## Boundaries

- It offers only functions whose metadata has `ui`, of one app per address, or the tools of one `mcp-client` server. For every other function, call it directly or use iii's `mcp-server`.
- It holds no sign-in: whoever reaches the address can ask for what it offers, as an agent. Do not publish it beyond the people who may.
- It cannot tell a view's call from the model's, and refuses every call, view reads included, while `agent-guard` or `approval-gate` is not running.
- A refusal that says the call needs a person's approval is final at the door: make the call where the agent harness runs, or in iii's console. Asking again through the door gets the same answer.
- One request has `callTimeoutSeconds` for everything in it, a batch included; a call that would start with no time left is refused.
- A page-only action belongs in the console, not through the door.
- Do not call `mcp-apps::mcp` yourself; the `http` worker calls it with each request. Do not call `mcp-apps::on-config-change`.

## Functions

- `mcp-apps::mcp` — the MCP endpoint of one app or one `mcp-client` server: tools, `ui://` views and their calls, over stateless Streamable HTTP.
