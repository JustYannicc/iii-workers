# signalbox-hello

Proves a worker can register with the engine and be called, and that one call can be followed across functions. It is the smallest complete worker in this repository, written with Effect and evlog through [`iii-effect`](../../packages/iii-effect); copy its folder to start a new one.

## Functions

| Function         | Input                | Returns                 |
| ---------------- | -------------------- | ----------------------- |
| `hello::greet`   | `{ "name": string }` | `{ "message": string }` |
| `hello::welcome` | `{ "name": string }` | `{ "message": string }` |

`hello::welcome` calls `hello::greet`. Both fail with `BlankName` for a blank name.

## Run

```sh
pnpm --filter signalbox-hello dev
pnpm call hello::greet '{"name":"Ada"}'
pnpm call hello::welcome '{"name":"Ada"}'
```

Each invocation prints one wide event in the worker's output and sends it to the engine. The two events of a `hello::welcome` call share a trace id:

```sh
pnpm call engine::logs::list '{"trace_id":"<traceId from the output>"}'
pnpm call engine::traces::tree '{"trace_id":"<traceId from the output>"}'
```

## Files every worker carries

| File | For |
| --- | --- |
| `iii.worker.yaml` | Name, start command and registry metadata |
| `README.md` | The worker's page on the registry |
| `skills/SKILL.md` | What an agent reads to decide whether and when to use the worker |
| `iii-permissions.yaml` | Which functions an agent may call without approval |
| `tests/` | At least one test |
| `src/contracts.ts` | The functions' contracts, which callers import |
