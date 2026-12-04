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
