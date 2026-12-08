# signalbox-door

Offers each app's functions that have a view to MCP hosts, one MCP address per app. An app is a worker; its address is `POST /mcp/<worker name>` on iii's `http` worker, such as `http://127.0.0.1:3111/mcp/<worker>` when the `http` worker listens on its default port. Point an MCP host (Claude, VS Code, T3 Code, the MCP Apps reference host) at that address and it offers the app's tools and draws their views. Views are declared on contracts; the [iii-effect README](https://github.com/JustYannicc/iii-workers/blob/main/packages/iii-effect/README.md#views) says how.

iii's own `mcp-server` offers fixed tools and markdown resources only, so it cannot carry a view; this door does nothing else.

## Install

```sh
iii call compose::add worker=signalbox-door
```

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

Entry `signalbox-door` in iii's configuration worker. Change it with `configuration::set`; the next request uses the new value.

| Setting | Default | What it does |
| --- | --- | --- |
| `closedApps` | `[]` | Apps (worker names) the door does not offer, such as an imported app whose views are someone else's code |
| `origins` | `[]` | Browser pages that may use the door, by origin, such as a browser MCP host's own page. MCP hosts that call from their own process (T3 Code, Claude Code, VS Code) send no origin and need none |
| `callTimeoutSeconds` | `30` | How long a tool call or a view read may take |

## What an address offers

Read from the engine on every request, so a worker that connects or leaves shows at once:

- **Tools:** the app's functions whose metadata has `ui`, named after their id with `::` written `__` (`shop::reserve` is `shop__reserve`). Each carries `_meta.ui` (`resourceUri`, `visibility`) as MCP Apps defines it, the older `_meta["ui/resourceUri"]` beside it, `readOnlyHint` for a function marked `read_only`, and its input and output schemas. A call answers the function's output as text and as `structuredContent`; a failure answers `isError` with what the function said.
- **Resources:** the app's views, `ui://<worker>/<view>.html`, read through the function the metadata names in `ui_read`, which must be the app's own.

Nothing else: the app's other functions, other apps' functions and other apps' views are unknown at this address. A function id that does not fit a tool name (`[A-Za-z0-9_-]`, 64 at most), or that collides with another after `::` becomes `__`, is left out; the request's wide event lists what was left out and why (`door.left`).

## What a view may call

MCP hosts let a view call only the server that showed it, and each app has its own address, so a view reaches only its own app. Of that app's functions, until rules decide per call:

- a view-only function (`visibility: ["app"]`) runs;
- a read-only function runs;
- any other function open to both is offered with `visibility: ["model"]`, and MCP hosts that follow the standard refuse it to a view.

The door cannot tell a view's call from the model's: MCP hosts forward both alike. The third rule holds only in MCP hosts that enforce visibility (T3 Code does; the reference host forwards every call). A view-only function must therefore do nothing an agent of the same app could not be allowed to do.

## Functions

| Function    | Input                                      | Returns         |
| ----------- | ------------------------------------------ | --------------- |
| `door::mcp` | iii's HTTP request, from the `http` worker | the HTTP answer |

`door::mcp` is routed `POST /mcp/:app` with a stable observer id, so a door that restarts takes its route back. It is stateless Streamable HTTP: one JSON answer per POST (202 for notifications only), no event stream, no sessions; `GET` gets 405 from the `http` worker. It answers 404 for an app that has nothing for the door or that a person closed, and 403 to a browser page whose origin is not in `origins`, localhost included. A browser host (such as the reference host) needs its page's origin listed there; never list a view's sandbox origin, since a view whose `csp` names the door's address could then call any app's address itself, past its MCP host.

## Where it can be reached

Wherever iii's `http` worker can be reached, and nowhere else. On an engine whose `http` worker listens on loopback only, an MCP host on another machine needs that worker published, or a tunnel to it. **There is no sign-in:** anyone who can reach the address can call every function it offers, the ones that change things included. Publish it only where everyone who can reach it may do that.

## Permissions

Agents call the door through an MCP host, never `door::mcp` directly; only the `http` worker should run it. `signalbox-door::on-config-change` re-reads the settings; agents may not call it.

## Observability

Each request is one wide event (`door.app`, `door.methods`, and for a call `door.tool`, `door.function`, `door.failed`), in the trace of the `http` worker's request; a tool call's function runs in the same trace.
