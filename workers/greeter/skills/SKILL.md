---
name: greeter
description: >-
  Greets a name. Call it to check that an engine routes calls to a worker, traces one call across functions, that an MCP host draws a worker's view, and that a worker reaches the engine's model router.
---

# greeter

The smallest complete worker: it connects to the engine, registers four functions with typed input and output (plus the settings and view hooks iii-effect adds), and answers; one calls another, and one is called only by the greeting's view. It exists to prove a setup end to end, from registration to a returned value, and as the starting point for new workers in the iii-workers repository.

## When to Use

- Checking that a newly set up engine accepts a worker and routes a call to it.
- Checking that a machine can reach an engine before debugging a real worker there.
- Checking that a call chain shows up as one trace with one wide event per function (`greeter::welcome`).
- Checking that an MCP host draws a worker's view: call `greeter::greet` through `mcp-apps`; the view's button calls `greeter::shout`.
- Checking that a worker reaches the engine's model router: set `model` and call `greeter::compose`.

## Boundaries

- It holds no state. Only `greeter::compose` calls out, to the engine's model router, and it spends tokens.
- The greeting word and the model are settings a person changes in iii (entry `greeter`); do not call `greeter::on-config-change`.

## Functions

- `greeter::greet` — return a greeting for the given name. A blank name fails with `BlankName`.
- `greeter::welcome` — greet the given name through `greeter::greet` and welcome them. A blank name fails with `BlankName`.
- `greeter::shout` — put a message in capitals. The greeting's view calls it; MCP hosts do not offer it to the model, though any caller may call it.
- `greeter::compose` — ask a model, through the engine's model router, for a one-line greeting. Fails with `NoModel` until the setting `model` names one, and with `ModelFailed` when the model does not answer.
- `greeter::on-greeted` — the greeting event: observe it, never call it (only greeter does).

## Observing events

`greeter::on-greeted` is called each time `greeter::greet` greets someone, with `event_id`, `name` and `word`. Act once per `event_id`. Two greetings can have the same name and word. Observe it to act on a greeting without changing greeter; filter on `input.name` for one person. It is not called while nothing observes it, and an observer that was away does not get what it missed.

```ts
worker.registerFunction("guestbook::on-greeted", async ({ input }) => {
  await sign(input.name);
  return null;
});
worker.observe(
  { function_id: "greeter::on-greeted", capture: ["input"] },
  "guestbook::on-greeted"
);
```
