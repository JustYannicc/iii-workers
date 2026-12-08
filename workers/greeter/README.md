# greeter

Greets a name, directly or through a second function, and shows the greeting in a view. Use it to check that an engine accepts a worker, routes a call to it, shows one call chain as one trace, and that an MCP host draws a worker's view.

## Install

```sh
iii call compose::add worker=greeter
```

## Quickstart

```sh
iii call greeter::greet name=Ada
# { "message": "Hello, Ada" }

iii call greeter::welcome name=Ada
# { "message": "Hello, Ada, welcome aboard" }
```

`greeter::welcome` calls `greeter::greet`, so both invocations share one trace, with one wide event for each.

## Configuration

Entry `greeter` in iii's configuration worker. Change it with `configuration::set` (or by editing the engine's `config/greeter.yaml`); the next call uses the new value, without a restart. The configuration worker checks every change against the schema below.

| Setting    | Default | What it does                                   |
| ---------- | ------- | ---------------------------------------------- |
| `greeting` | `Hello` | The word `greeter::greet` puts before the name |

```json
{ "id": "greeter", "value": { "greeting": "Hi" } }
```

## Functions

| Function | Does | Fails with |
| --- | --- | --- |
| `greeter::greet` | A greeting for a name | `BlankName` |
| `greeter::welcome` | A greeting through `greeter::greet`, and a welcome | `BlankName`, `CallFailed` |
| `greeter::shout` | A message in capitals |  |

`greeter::shout` puts a message in capitals; only the greeting's view calls it. `BlankName` means the name was empty or only spaces; `CallFailed` means `greeter::greet` failed for another reason (timed out, not running).

## View

`greeter::greet` has a view, `views/greet.html`: MCP hosts that call it through [`signalbox-door`](https://github.com/JustYannicc/iii-workers/tree/main/workers/door) at `/mcp/greeter` draw the greeting with a "Shout it" button, which calls `greeter::shout`. `greeter::shout` is marked for views only (`visibility: ["app"]`), so MCP hosts do not offer it to the model. `greeter::ui-read` hands out the view's HTML.

## Permissions

All three functions are pure, so agents may call them without approval; so may `greeter::ui-read`, which only hands out the view. `greeter::on-config-change` re-reads the settings when the configuration worker reports a change; agents may not call it.

## Observability

Each invocation is one wide event in the engine's logs (`engine::logs::list` with the call's trace id), with the name and the greeting word on it.
