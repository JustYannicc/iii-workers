---
name: signalbox-hello
description: >-
  A two-function greeting worker to call when checking that an engine routes calls to a worker and traces one call across functions.
---

# signalbox-hello

The smallest complete worker: it connects to the engine, registers two functions with typed input and output, and answers; one calls the other. It exists to prove a setup end to end, from registration to a returned value, and as the starting point for new workers in the iii-workers repository.

## When to Use

- Checking that a newly set up engine accepts a worker and routes a call to it.
- Checking that a machine can reach an engine before debugging a real worker there.
- Checking that a call chain shows up as one trace with one wide event per function (`hello::welcome`).
- Checking that an MCP host draws a worker's view: call `hello::greet` through the door; the view's button calls `hello::shout`.

## Boundaries

- It holds no state and calls nothing outside itself. For real greetings, write them yourself.
- The greeting word is a setting a person changes in iii (entry `signalbox-hello`); do not call `signalbox-hello::on-config-change`.

## Functions

- `hello::greet` — return a greeting for the given name. A blank name fails with `BlankName`.
- `hello::welcome` — greet the given name through `hello::greet` and welcome them. A blank name fails with `BlankName`.
- `hello::shout` — put a message in capitals. Only the greeting's view calls it; MCP hosts do not offer it to agents.
