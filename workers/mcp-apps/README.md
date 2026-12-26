# mcp-apps

Offers each app's functions that have a view to MCP hosts, one MCP address per app. An app is a worker; its address is `POST /mcp/<worker name>` on iii's `http` worker, such as `http://127.0.0.1:3111/mcp/<worker>` when the `http` worker listens on its default port. Point an MCP host (Claude, VS Code, T3 Code, the MCP Apps reference host) at that address and it offers the app's tools and draws their views. Views are declared on contracts; the [iii-effect README](https://github.com/JustYannicc/iii-workers/blob/main/packages/iii-effect/README.md#views) says how.

iii's own `mcp-server` offers fixed tools and markdown resources only, so it cannot carry a view; this door does nothing else.

## Install

```sh
iii call compose::add worker=mcp-apps
iii call compose::add worker=agent-guard
```

Every call the door makes for an MCP host, a tool or a view's reader, asks [`agent-guard`](https://github.com/JustYannicc/iii-workers/tree/main/workers/agent-guard) first, then iii's stock [`approval-gate`](https://github.com/iii-hq/workers/tree/main/approval-gate). With either not running, the door refuses everything, read-only calls and views included.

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

Entry `default-mcp-apps` in the default Compose namespace (`mcp-apps` when started directly). Change it with `configuration::set`; the next request uses the new value.

| Setting | Default | What it does |
| --- | --- | --- |
| `closedApps` | `[]` | Apps (worker names) the door does not offer, such as an imported app whose views are someone else's code. Naming `mcp-client` closes all its servers |
| `openServers` | `[]` | MCP servers reached through `mcp-client`, by their name there, that have an address (`mcp::<server>`). Closed until named: a server's views are someone else's code |
| `mcpClient` | `mcp-client` | The worker name of iii's `mcp-client`, whose servers those are. It must be the name that worker runs under: with another one, the door takes `mcp-client` for an ordinary app and offers the tools with `ui` metadata of all its servers at its address, whatever `openServers` says (each call still passes the checks below) |
| `origins` | `[]` | Browser pages that may use the door, by origin, such as a browser MCP host's own page. MCP hosts that call from their own process (T3 Code, Claude Code, VS Code) send no origin and need none |
| `callTimeoutSeconds` | `25` | How long one request may take, from when it arrives: both hooks and the call itself, for every message of a batch. A call that would start with no time left is refused and never starts. Keep it below the `http` worker's own request limit (30 s by default), so no call starts after the MCP host stopped waiting. A call that started and ran out of time is only no longer waited for: it may still finish, so a write the host saw time out may have happened |
| `hookTimeoutSeconds` | `5` | How long `agent-guard` and `approval-gate` may each take to answer before a call is refused; never longer than the request's time left |

One choice is not a setting, because any worker can write a settings entry: the worker the door answers, by the engine's name for it, is `MCP_APPS_HTTP_WORKER` in the door's environment, `http` when unset.

## What an address offers

Read from the engine on every request, so a worker that connects or leaves shows at once:

- **Tools:** the app's functions whose metadata has `ui`, except any that is `callers: "app"` (only its worker and console page call it), `returns_credential`, marked `on_behalf` `spends`, `sends`, `acts_physically`, `deletes_for_good` or `administers` (it runs only on a person's approval of exactly that call, which no call through this door carries), `private` or `internal`, and any `visibility: ["app"]` one whose metadata says nothing of its callers (a worker built before that mark, whose page-only functions look exactly so; deploy such a worker's new build before the door), named after their id with `::` written `__` (`shop::reserve` is `shop__reserve`). Each carries the function's `title` (its id without one), `_meta.ui` (`resourceUri`, `visibility`) as MCP Apps defines it, the older `_meta["ui/resourceUri"]` beside it, `readOnlyHint` for a function marked `read_only`, and its input and output schemas. A call answers the function's output as text and as `structuredContent`; a failure answers `isError` with the function's id and the failure's code (or a typed failure's tag), never the text it failed with.
- **Resources:** the app's views, `ui://<worker>/<view>.html`, read through the function the metadata names in `ui_read`, which must be exactly the app's own `<worker>::ui-read`, in its listing, `internal` (as `serve` registers it), and none of page-only, credential-returning, private or one of the `on_behalf` marks above. A tool whose reader is not so is offered without its view.

Nothing else: the app's other functions, other apps' functions and other apps' views are unknown at this address. A function id that does not fit a tool name (`[A-Za-z0-9_-]`, 64 at most), or that collides with another after `::` becomes `__`, is left out; the request's wide event lists what was left out and why (`door.left`).

## MCP servers through mcp-client

An MCP server that iii's stock [`mcp-client`](https://github.com/iii-hq/workers/tree/main/mcp-client) connects has an address of its own too: `POST /mcp/mcp::<server>`, the namespace of its functions (`mcp::excalidraw` for `mcp::excalidraw::*`). It offers what the server itself offered, under the same names, so the server's views call it as they would call the server:

- **Tools:** every tool of that server, under its name on the server (`create_view`, not `mcp__excalidraw__create_view`), because that is the name its views call it by. A tool's `ui` metadata (`resourceUri`, `visibility`) is passed on, its title and annotations too; the rule below for what a view may call applies as for an app. A result is passed on as the server sent it: its blocks, `structuredContent` and `_meta`. No `outputSchema` is offered, since `mcp-client` leaves out a `structuredContent` larger than it hands on.
- **Resources:** the server's own `ui://` views, read through `mcp::<server>::ui::read` and only that, when mcp-client registers it `internal` and marks it as that server's reader (`mcp.views: true`, `mcp.server: <server>`).
- Nothing of another server, and none of the server's resources, prompts or instructions functions.

The server's views and their `ui` metadata need an `mcp-client` that keeps them: iii merged that change (iii-hq/workers#2108) after 0.2.2, which drops them, so with 0.2.2 an address offers the server's tools without views until [the release that has it](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md#mcp-client-keep-mcp-apps-views-and-typed-results) is installed. A server's views are its own code: **no server has an address until a person names it in `openServers`.** Opening one also trusts its marks: a tool the server calls read-only (`readOnlyHint`) is open to its views as a read-only function of ours would be, while a tool that changes things and declares no `visibility` is offered to the model alone, so a view that calls it is refused, as at an app's address. `mcp-client` itself has no address (its servers are reached one at a time), and naming it in `closedApps` closes all of them. The door takes the engine's word for which functions are `mcp-client`'s: whatever connects under that name could add to them, and could call them directly anyway.

## Every call is an agent's

Nobody at the door is proven. An MCP host such as Claude Desktop reaches it through a local bridge that sends no origin, and forwards a view's call as an ordinary `tools/call`, the same as the model's; a script on the same machine looks the same. So the door treats every call it makes for an MCP host as an agent's: a tool call, a `resources/read` and its view reader, and an MCP server's tools and reader. Before each, it asks, in order, each failing closed:

1. **`agent-guard::pre-call`**, with the function's id and namespace, under a session id of the door's own per request (`mcp-apps:<random>`). A `deny` refuses the call. No answer, an error, a timeout or no guard running refuses it too.
2. **`approval::evaluate`**, `approval-gate`'s probe: the same decision as `approval::gate` for the call and its arguments, without writing a pending record. It says `exact: true`, since the call runs with these very arguments, so the allow of a policy that judges them counts. `allow` runs the call and `deny` refuses it. `needs_approval`, or any other verdict, refuses it with _"This needs a person's approval for this exact call, which the door cannot ask for: do it where the agent harness runs, or in iii's console."_ No answer, or no `approval-gate` running, refuses everything, read-only calls included.

The door never holds a call for a person and never puts one on the person's pending list: an MCP host has no way to wait for a decision past the `http` worker's request limit, and a person's approval of one exact call is carried by the agent harness. A call that needs one is made there.

**One deadline per request.** It starts when the request arrives and lasts `callTimeoutSeconds`. Each hook may take `hookTimeoutSeconds` or the time left, whichever is shorter; the call itself gets the time left. A call that would start with no time left is refused and never starts. The messages of one batch share the deadline.

**Fixed words.** A refusal is a tool result with `isError` (for `resources/read`, a JSON-RPC error) in a fixed sentence naming only ids: the function, the door's session, the call, and a hook's error code. Nothing agent-guard or approval-gate gives as a reason, and nothing another worker said when it failed, reaches the MCP host or the wide event. A person who should act on a page-only function, or approve a call, does so in the console or where the agent harness runs.

## What a view may call

MCP hosts let a view call only the server that showed it, and each app has its own address, so a view reaches only its own app. Of the functions the address offers, until rules decide per call:

- a view-only function (`visibility: ["app"]`) is offered to views;
- a read-only function is offered to views;
- any other function open to both is offered with `visibility: ["model"]`, and MCP hosts that follow the standard refuse it to a view.

The third rule holds only in MCP hosts that enforce visibility (T3 Code does; the reference host forwards every call), and every call passes the checks above either way. A function a view calls therefore says `callers: "any"` beside `visibility: ["app"]`: it is one an agent may call. `callers: "app"` means only the worker itself and its console page, and the door never offers it. The door answers only iii's http worker, the one that runs its route: another worker or `iii call` calling `mcp-apps::mcp` is refused with 403, so it cannot relay through the door that way. Whoever runs the engine names that worker in the door's environment, `MCP_APPS_HTTP_WORKER` (`http` when unset), never in a setting, which any worker can write. The check is by name, not identity: a worker that connects as `http` while the stock http worker is down passes it.

## Functions

| Function | Input | Returns |
| --- | --- | --- |
| `mcp-apps::mcp` | iii's HTTP request, from the `http` worker | the HTTP answer |

`mcp-apps::mcp` is routed `POST /mcp/:app` with a stable observer id, so a door that restarts takes its route back. It is stateless Streamable HTTP: one JSON answer per POST (202 for notifications only), no event stream, no sessions; `GET` gets 405 from the `http` worker. It answers 404 for an app that has nothing for the door or that a person closed, for an MCP server nobody opened, and 403 to a browser page whose origin is not in `origins`, localhost included. A browser host (such as the reference host) needs its page's origin listed there; never list a view's sandbox origin, since a view whose `csp` names the door's address could then call any app's address itself, past its MCP host.

## Where it can be reached

Wherever iii's `http` worker can be reached, and nowhere else. On an engine whose `http` worker listens on loopback only, an MCP host on another machine needs that worker published, or a tunnel to it. **There is no sign-in:** anyone who can reach the address can ask for every function it offers, as an agent would: `agent-guard` and `approval-gate` decide each call, and one that needs a person's approval is refused. Publish it only where everyone who can reach it may do that.

## Permissions

Agents call the door through an MCP host, never `mcp-apps::mcp` directly; it answers only the `http` worker (`MCP_APPS_HTTP_WORKER`), and refuses anyone else with 403. `mcp-apps::on-config-change` re-reads the settings; agents may not call it.

## Observability

Each request is one wide event (`door.app`, `door.methods`, and for a call `door.tool` or `door.resource`, `door.function`, `door.session`, `door.call`, what each hook answered in `door.guard` and `door.gate` (a decision, a verdict, or `unanswered:` and an error code), the fixed sentence of a refusal in `door.refused`, the failure's code in `door.failed`), in the trace of the `http` worker's request; the function a call reaches runs in the same trace.
