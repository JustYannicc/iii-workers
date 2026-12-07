# signalbox-hello

Greets a name, directly or through a second function, and shows the greeting in a view. Use it to check that an engine accepts a worker, routes a call to it, shows one call chain as one trace, and that an MCP host draws a worker's view.

## Functions

| Function | Input | Returns | Fails with |
| --- | --- | --- | --- |
| `hello::greet` | `{ "name": string }` | `{ "message": string }` | `BlankName` |
| `hello::welcome` | `{ "name": string }` | `{ "message": string }` | `BlankName`, `CallFailed` |
| `hello::shout` | `{ "message": string }` | `{ "message": string }` |  |

`hello::welcome` calls `hello::greet`, so both invocations share one trace. `hello::shout` puts a message in capitals; only the greeting's view calls it. `BlankName` means the name was empty or only spaces; `CallFailed` means `hello::greet` failed for another reason (timed out, not running).

## View

`hello::greet` has a view, `views/greet.html`: MCP hosts that call it through [`signalbox-door`](../door) at `/mcp/signalbox-hello` draw the greeting with a "Shout it" button, which calls `hello::shout`. `hello::shout` is marked for views only (`visibility: ["app"]`), so MCP hosts do not offer it to the model. `signalbox-hello::ui-read` hands out the view's HTML.

## Settings

Entry `signalbox-hello` in iii's configuration worker. Change it with `configuration::set` (or by editing the engine's `config/signalbox-hello.yaml`); the next call uses the new value, without a restart. The configuration worker checks every change against the schema below.

| Setting    | Default | What it does                                 |
| ---------- | ------- | -------------------------------------------- |
| `greeting` | `Hello` | The word `hello::greet` puts before the name |

```json
{ "id": "signalbox-hello", "value": { "greeting": "Hi" } }
```

## Permissions

All three functions are pure, so agents may call them without approval; so may `signalbox-hello::ui-read`, which only hands out the view. `signalbox-hello::on-config-change` re-reads the settings when the configuration worker reports a change; agents may not call it.

## Observability

Each invocation is one wide event in the engine's logs (`engine::logs::list` with the call's trace id), with the name and the greeting word on it.
