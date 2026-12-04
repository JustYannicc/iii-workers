# signalbox-hello

Greets a name, directly or through a second function. Use it to check that an engine accepts a worker, routes a call to it, and shows one call chain as one trace.

## Functions

| Function | Input | Returns | Fails with |
| --- | --- | --- | --- |
| `hello::greet` | `{ "name": string }` | `{ "message": string }` | `BlankName` |
| `hello::welcome` | `{ "name": string }` | `{ "message": string }` | `BlankName`, `CallFailed` |

`hello::welcome` calls `hello::greet`, so both invocations share one trace. `BlankName` means the name was empty or only spaces; `CallFailed` means `hello::greet` failed for another reason (timed out, not running).

## Settings

Entry `signalbox-hello` in iii's configuration worker. Change it with `configuration::set` (or by editing the engine's `config/signalbox-hello.yaml`); the next call uses the new value, without a restart. The configuration worker checks every change against the schema below.

| Setting    | Default | What it does                                 |
| ---------- | ------- | -------------------------------------------- |
| `greeting` | `Hello` | The word `hello::greet` puts before the name |

```json
{ "id": "signalbox-hello", "value": { "greeting": "Hi" } }
```

## Permissions

Both functions are pure, so agents may call them without approval. `signalbox-hello::on-config-change` re-reads the settings when the configuration worker reports a change; agents may not call it.

## Observability

Each invocation is one wide event in the engine's logs (`engine::logs::list` with the call's trace id), with the name and the greeting word on it.
