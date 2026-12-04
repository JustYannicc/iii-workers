---
name: signalbox-hello
description: >-
  A one-function worker that answers with a greeting. Call it to check that an engine routes calls to a worker, and copy it to start a new worker.
---

# signalbox-hello

The smallest complete worker: it connects to the engine, registers one function with typed input and output, and answers. It exists to prove a setup end to end, from registration to a returned value, and as the starting point for new workers in the iii-workers repository.

## When to Use

- Checking that a newly set up engine accepts a worker and routes a call to it.
- Checking that a machine can reach an engine before debugging a real worker there.

## Boundaries

- It holds no state and calls nothing else. For real greetings, write them yourself.

## Functions

- `hello::greet` — return a greeting for the given name.
