# mcp-apps

Offers each app's functions that have a view to MCP hosts, one MCP address per app. An app is a worker; its address is `POST /mcp/<worker name>` on iii's `http` worker, such as `http://127.0.0.1:3111/mcp/<worker>` when the `http` worker listens on its default port. Point an MCP host (Claude, VS Code, T3 Code, the MCP Apps reference host) at that address and it offers the app's tools and draws their views. Views are declared on contracts; the [iii-effect README](https://github.com/JustYannicc/iii-workers/blob/main/packages/iii-effect/README.md#views) says how.

iii's own `mcp-server` offers fixed tools and markdown resources only, so it cannot carry a view; this door does nothing else.

## Install

```sh
iii call compose::add worker=mcp-apps
iii call compose::add worker=agent-guard
```

Every tool call through the door asks [`agent-guard`](https://github.com/JustYannicc/iii-workers/tree/main/workers/agent-guard) first and is refused while it is not running. iii's stock [`approval-gate`](https://github.com/iii-hq/workers/tree/main/approval-gate) decides next; without it, only read-only functions run.

## Quickstart

Add an app that has a view, such as `greeter`, and ask its address for its tools, as an MCP host does:

```sh
iii call compose::add worker=greeter
curl -s http://127.0.0.1:3111/mcp/greeter -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
# { "jsonrpc": "2.0", "id": 1, "result": { "tools": [ { "name": "greeter__greet", "_meta": { "ui": { "resourceUri": "ui://greeter/greet.html", … } }, … } ] } }
```

Then point an MCP host at `http://127.0.0.1:3111/mcp/greeter`: it offers `greeter__greet` and draws the greeting.

## Configuration

Entry `mcp-apps` in iii's configuration worker. Change it with `configuration::set`; the next request uses the new value.

| Setting | Default | What it does |
| --- | --- | --- |
| `closedApps` | `[]` | Apps (worker names) the door does not offer, such as an imported app whose views are someone else's code. Naming `mcp-client` closes all its servers |
| `openServers` | `[]` | MCP servers reached through `mcp-client`, by their name there, that have an address (`mcp::<server>`). Closed until named: a server's views are someone else's code |
| `mcpClient` | `mcp-client` | The worker name of iii's `mcp-client`, whose servers those are |
| `origins` | `[]` | Browser pages that may use the door, by origin, such as a browser MCP host's own page. MCP hosts that call from their own process (T3 Code, Claude Code, VS Code) send no origin and need none |
| `callTimeoutSeconds` | `25` | How long a tool call or a view read may take; a call `approval-gate` holds first waits up to this long for a person. Keep it below the `http` worker's own request limit (30 s by default), or give that a longer limit than both together: otherwise the MCP host is told the request timed out while a held call may still be allowed and run |
| `hookTimeoutSeconds` | `5` | How long `agent-guard` and `approval-gate` may each take to answer before a call is refused |

One choice is not a setting, because any worker can write a settings entry: the worker the door answers, by the engine's name for it, is `MCP_APPS_HTTP_WORKER` in the door's environment, `http` when unset.

## What an address offers

Read from the engine on every request, so a worker that connects or leaves shows at once:

- **Tools:** the app's functions whose metadata has `ui`, except any that is `callers: "app"` (only its worker and console page call it), `returns_credential`, `private` or `internal`, and any `visibility: ["app"]` one whose metadata says nothing of its callers (a worker built before that mark, whose page-only functions look exactly so; deploy such a worker's new build before the door), named after their id with `::` written `__` (`shop::reserve` is `shop__reserve`). Each carries `_meta.ui` (`resourceUri`, `visibility`) as MCP Apps defines it, the older `_meta["ui/resourceUri"]` beside it, `readOnlyHint` for a function marked `read_only`, and its input and output schemas. A call answers the function's output as text and as `structuredContent`; a failure answers `isError` with what the function said.
- **Resources:** the app's views, `ui://<worker>/<view>.html`, read through the function the metadata names in `ui_read`, which must be the app's own and neither page-only, credential-returning nor private.

Nothing else: the app's other functions, other apps' functions and other apps' views are unknown at this address. A function id that does not fit a tool name (`[A-Za-z0-9_-]`, 64 at most), or that collides with another after `::` becomes `__`, is left out; the request's wide event lists what was left out and why (`door.left`).

## MCP servers through mcp-client

An MCP server that iii's stock [`mcp-client`](https://github.com/iii-hq/workers/tree/main/mcp-client) connects has an address of its own too: `POST /mcp/mcp::<server>`, the namespace of its functions (`mcp::excalidraw` for `mcp::excalidraw::*`). It offers what the server itself offered, under the same names, so the server's views call it as they would call the server:

- **Tools:** every tool of that server, under its name on the server (`create_view`, not `mcp__excalidraw__create_view`), because that is the name its views call it by. A tool's `ui` metadata (`resourceUri`, `visibility`) is passed on, its title and annotations too; the rule below for what a view may call applies as for an app. A result is passed on as the server sent it: its blocks, `structuredContent` and `_meta`. No `outputSchema` is offered, since `mcp-client` leaves out a `structuredContent` larger than it hands on.
- **Resources:** the server's own `ui://` views, read through `mcp::<server>::ui::read` and only that.
- Nothing of another server, and none of the server's resources, prompts or instructions functions.

The server's views and their `ui` metadata need an `mcp-client` that keeps them: iii merged that change (iii-hq/workers#2108) after 0.2.2, which drops them, so with 0.2.2 an address offers the server's tools without views until [the release that has it](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md#mcp-client-keep-mcp-apps-views-and-typed-results) is installed. A server's views are its own code: **no server has an address until a person names it in `openServers`.** Opening one also trusts its marks: a tool the server calls read-only (`readOnlyHint`) is open to its views as a read-only function of ours would be, while a tool that changes things and declares no `visibility` is offered to the model alone, so a view that calls it is refused, as at an app's address. `mcp-client` itself has no address (its servers are reached one at a time), and naming it in `closedApps` closes all of them. The door takes the engine's word for which functions are `mcp-client`'s: whatever connects under that name could add to them, and could call them directly anyway.

## Every call is an agent's

Nobody at the door is proven. An MCP host such as Claude Desktop reaches it through a local bridge that sends no origin, and forwards a view's call as an ordinary `tools/call`, the same as the model's; a script on the same machine looks the same. So the door treats every tool call as an agent's, and before it runs asks what iii's agent harness asks, in the same order, each failing closed:

1. **`agent-guard::pre-call`**, with the function's id and namespace. A `deny` refuses the call with the guard's reason; no answer, or no guard running, refuses it too.
2. **`approval::gate`**, iii's stock `approval-gate` hook, with the call as the harness would send it (its arguments included) under a session id of the door's own per request (`mcp-apps:<random>`) and a call id per tool call. `continue` runs the call and `deny` refuses it. `hold` puts it on the person's pending list, and the door waits for their decision, delivered by `approval::on-pending-resolved` to the door's observer, up to `callTimeoutSeconds`: allowed, it runs; denied, it is refused with their reason; not decided in time, the door denies it on the list (waiting up to `hookTimeoutSeconds` for that), answers "not approved in time", and never runs it later. Whether the engine also ends the door's wait when the `http` worker gives up on the request first was not seen, which is why `callTimeoutSeconds` stays below that limit. With no `approval-gate` running, a function not marked `read_only` is refused and a read-only one runs.

A refusal is a tool result with `isError`, saying why. A person who should act on a page-only function does so in the console, which calls over the worker port, not through the door.

`approval-gate` settles a person's allow through the agent harness (`harness::function::resolve`), which answers "unknown call" for the door's session and lets the gate go on; with no `harness` worker running, the gate keeps the call pending and the door's wait runs out. A function marked to need a person's own approval (`person-approval`'s `spends`, `sends`, `acts_physically`) refuses a call that did not come through the harness anyway.

## What a view may call

MCP hosts let a view call only the server that showed it, and each app has its own address, so a view reaches only its own app. Of the functions the address offers, until rules decide per call:

- a view-only function (`visibility: ["app"]`) is offered to views;
- a read-only function is offered to views;
- any other function open to both is offered with `visibility: ["model"]`, and MCP hosts that follow the standard refuse it to a view.

The third rule holds only in MCP hosts that enforce visibility (T3 Code does; the reference host forwards every call), and every call passes the hooks above either way. A function a view calls therefore says `callers: "any"` beside `visibility: ["app"]`: it is one an agent may call. `callers: "app"` means only the worker itself and its console page, and the door never offers it. The door answers only iii's http worker, the one that runs its route: another worker or `iii call` calling `mcp-apps::mcp` is refused with 403, so it cannot relay through the door that way. Whoever runs the engine names that worker in the door's environment, `MCP_APPS_HTTP_WORKER` (`http` when unset), never in a setting, which any worker can write. The check is by name, not identity: a worker that connects as `http` while the stock http worker is down passes it.

## Functions

| Function | Input | Returns |
| --- | --- | --- |
| `mcp-apps::mcp` | iii's HTTP request, from the `http` worker | the HTTP answer |
| `mcp-apps::approval-resolved` | `approval::on-pending-resolved`'s event, from the door's own observer | whether a held call was released |

`mcp-apps::mcp` is routed `POST /mcp/:app` with a stable observer id, so a door that restarts takes its route back. It is stateless Streamable HTTP: one JSON answer per POST (202 for notifications only), no event stream, no sessions; `GET` gets 405 from the `http` worker. It answers 404 for an app that has nothing for the door or that a person closed, for an MCP server nobody opened, and 403 to a browser page whose origin is not in `origins`, localhost included. A browser host (such as the reference host) needs its page's origin listed there; never list a view's sandbox origin, since a view whose `csp` names the door's address could then call any app's address itself, past its MCP host.

## Where it can be reached

Wherever iii's `http` worker can be reached, and nowhere else. On an engine whose `http` worker listens on loopback only, an MCP host on another machine needs that worker published, or a tunnel to it. **There is no sign-in:** anyone who can reach the address can ask for every function it offers, as an agent would: `agent-guard` and `approval-gate` decide each call, and a write waits for a person. Publish it only where everyone who can reach it may do that.

## Permissions

Agents call the door through an MCP host, never `mcp-apps::mcp` directly; it answers only the `http` worker (`MCP_APPS_HTTP_WORKER`), and refuses anyone else with 403. `mcp-apps::on-config-change` re-reads the settings; agents may not call it. `mcp-apps::approval-resolved` is run by the door's observer of `approval::on-pending-resolved`, filtered to the door's own sessions; it releases a held call only for the engine's delivery of that event through that observer (whose id is new each start), and agents may not call it.

## Observability

Each request is one wide event (`door.app`, `door.methods`, and for a call `door.tool`, `door.function`, `door.session`, `door.call`, what each hook answered in `door.guard`, `door.gate` and `door.held`, `door.refused`, `door.failed`), in the trace of the `http` worker's request; a tool call's function runs in the same trace.
