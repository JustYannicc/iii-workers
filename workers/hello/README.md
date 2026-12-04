# signalbox-hello

Proves a worker can register with the engine and be called. It is the smallest complete worker in this repository; copy its folder to start a new one.

## Functions

| Function       | Input                | Returns                 |
| -------------- | -------------------- | ----------------------- |
| `hello::greet` | `{ "name": string }` | `{ "message": string }` |

## Run

```sh
pnpm --filter signalbox-hello dev
pnpm call hello::greet '{"name":"Ada"}'
```

## Files every worker carries

| File | For |
| --- | --- |
| `iii.worker.yaml` | Name, start command and registry metadata |
| `README.md` | The worker's page on the registry |
| `skills/SKILL.md` | What an agent reads to decide whether and when to use the worker |
| `iii-permissions.yaml` | Which functions an agent may call without approval |
| `tests/` | At least one test |
