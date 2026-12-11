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

`greeter::greet` has a view, `views/greet.html`: MCP hosts that call it through [`mcp-apps`](https://github.com/JustYannicc/iii-workers/tree/main/workers/mcp-apps) at `/mcp/greeter` draw the greeting with a "Shout it" button, which calls `greeter::shout`. `greeter::shout` is marked for views only (`visibility: ["app"]`), so MCP hosts do not offer it to the model. `greeter::ui-read` hands out the view's HTML.

## Permissions

All three functions are pure, so agents may call them without approval; so may `greeter::ui-read`, which only hands out the view. `greeter::on-config-change` re-reads the settings when the configuration worker reports a change; agents may not call it.

## Observability

Each invocation is one wide event in the engine's logs (`engine::logs::list` with the call's trace id), with the name and the greeting word on it.

## What this template shows

`pnpm new-worker` copies this folder and drops this section. Each line is a convention in [AGENTS.md](https://github.com/JustYannicc/iii-workers/blob/main/AGENTS.md) and where the template shows it; `pnpm check:worker` holds the ones a script can judge, so a copy starts green. A pull request that changes a convention changes this template, this list and the check with it.

| Convention | Where |
| --- | --- |
| A contract: id, typed input and output, typed failures | `src/contracts.ts` (`greet`, `BlankName`) |
| A handler in Effect, with its business key on the wide event | `src/greet.ts` (`greetLive`) |
| A call to another function through its contract, its failures passed on typed | `src/greet.ts` (`welcomeLive` calls `greet`) |
| A setting a person changes while the worker runs, read on each call | `src/settings.ts`, read in `src/greet.ts` |
| A view: one HTML file, `view:` on the contract, a function only the view calls (`visibility: ["app"]`), a function that changes nothing (`readOnly`) | `views/greet.html`, `src/contracts.ts` (`greet`, `shout`) |
| Contracts other workers import | `package.json` (`exports: ./contracts`) |
| A type check by the Effect-patched tsrs: type errors and Effect's diagnostics, warnings failing too | `package.json` (`typecheck: effect-tsgo tsrs --noEmit -p tsconfig.json`), `tsconfig.json` (extends the base, no plugins of its own) |
| Tests on `testLayer`, reading the wide events; a test that waits with `waitFor` for what it asserts | `tests/greet.test.ts` (the last test changes the setting and waits for the new greeting) |
| Permissions: pure functions allowed, the reload hook denied | `iii-permissions.yaml` |
| A skill in iii's layout | `skills/SKILL.md` |
| A README that is a registry page: Install, Quickstart, Configuration first | this file |
