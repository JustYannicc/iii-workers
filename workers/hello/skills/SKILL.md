---
name: signalbox-hello
description: >-
  A two-function worker that answers with a greeting. Call it to check that an engine routes calls to a worker and traces a call across functions, and copy it to start a new worker.
---

# signalbox-hello

The smallest complete worker: it connects to the engine, registers two functions with typed input and output, and answers; one calls the other. It exists to prove a setup end to end, from registration to a returned value, and as the starting point for new workers in the iii-workers repository.

## When to Use

- Checking that a newly set up engine accepts a worker and routes a call to it.
- Checking that a machine can reach an engine before debugging a real worker there.
- Checking that a call chain shows up as one trace with one wide event per function (`hello::welcome`).

## Boundaries

- It holds no state and calls nothing outside itself. For real greetings, write them yourself.
- A blank name fails with `BlankName`.

## Functions

- `hello::greet` — return a greeting for the given name.
- `hello::welcome` — greet the given name through `hello::greet` and welcome them.
