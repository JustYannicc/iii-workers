import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Schema } from "effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import { defineFunction } from "iii-effect/contract";

import { action, query } from "../src/index.ts";
import { fakeConsole, typedFailure } from "../src/testing.ts";

class BlankName extends Schema.TaggedError<BlankName>()("BlankName", {
  given: Schema.String,
}) {}

const greet = defineFunction({
  description: "Greets a name.",
  error: BlankName,
  id: "greeter::greet",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.Struct({ message: Schema.String }),
});
const recent = defineFunction({
  description: "The last greetings.",
  id: "greeter::recent",
  input: Schema.Struct({}),
  output: Schema.Struct({ greetings: Schema.Array(Schema.String) }),
});

await test("a query calls the function by its contract and decodes its output", async () => {
  const console = fakeConsole(() => ({ greetings: ["Hello, Ada"] }));
  const registry = console.registry();
  const greetings = query(recent, {});
  registry.mount(greetings);
  const value = await Effect.runPromise(
    AtomRegistry.getResult(registry, greetings)
  );
  assert.deepEqual(value, { greetings: ["Hello, Ada"] });
  assert.deepEqual(console.calls, [
    { functionId: "greeter::recent", payload: {} },
  ]);
});

await test("a query reads again when a function it names runs, and keeps the last output meanwhile", async () => {
  let answer = ["Hello, Ada"];
  const console = fakeConsole(() => ({ greetings: answer }));
  const registry = console.registry();
  const greetings = query(recent, {}, [greet]);
  registry.mount(greetings);
  await Effect.runPromise(AtomRegistry.getResult(registry, greetings));
  assert.deepEqual(
    console.observers.map((o) => o.source),
    ["greeter::greet"]
  );
  answer = ["Hello, Ada", "Hello, Grace"];
  await console.fire("greeter::greet");
  const after = await Effect.runPromise(
    AtomRegistry.getResult(registry, greetings, { suspendOnWaiting: true })
  );
  assert.deepEqual(after.greetings, ["Hello, Ada", "Hello, Grace"]);
  assert.equal(console.calls.length, 2);
});

await test("a query still reads when the console refuses to observe", async () => {
  const console = fakeConsole(() => ({ greetings: [] }));
  console.refuseObserve();
  const registry = console.registry();
  const greetings = query(recent, {}, [greet]);
  registry.mount(greetings);
  assert.deepEqual(
    await Effect.runPromise(AtomRegistry.getResult(registry, greetings)),
    {
      greetings: [],
    }
  );
});

await test("an action's typed failure arrives as the contract's own error", async () => {
  const console = fakeConsole(() => {
    throw typedFailure("greeter::greet", { _tag: "BlankName", given: "" });
  });
  const registry = console.registry();
  const greetName = action(greet);
  registry.mount(greetName);
  registry.set(greetName, { name: "" });
  const error = await Effect.runPromise(
    Effect.flip(AtomRegistry.getResult(registry, greetName))
  );
  assert.ok(error instanceof BlankName);
  assert.deepEqual(console.calls, [
    { functionId: "greeter::greet", payload: { name: "" } },
  ]);
});

await test("a failure that is iii's own arrives as CallFailed with its code", async () => {
  const console = fakeConsole(() => {
    throw Object.assign(new Error("function not found"), {
      code: "function_not_found",
    });
  });
  const registry = console.registry();
  const greetings = query(recent, {});
  registry.mount(greetings);
  const error = await Effect.runPromise(
    Effect.flip(AtomRegistry.getResult(registry, greetings))
  );
  assert.equal(error._tag, "CallFailed");
});

await test("a query whose input reads an atom reads again when it changes, with one watcher", async () => {
  const console = fakeConsole((_id, payload) => ({
    message: JSON.stringify(payload),
  }));
  const registry = console.registry();
  const who = Atom.make("Ada");
  const greeting = query(greet, (get) => ({ name: get(who) }), [greet]);
  registry.mount(who);
  registry.mount(greeting);
  await Effect.runPromise(AtomRegistry.getResult(registry, greeting));
  registry.set(who, "Grace");
  const after = await Effect.runPromise(
    AtomRegistry.getResult(registry, greeting, { suspendOnWaiting: true })
  );
  assert.equal(after.message, '{"name":"Grace"}');
  assert.equal(console.observers.length, 1);
});

await test("a query with nothing to watch registers nothing with the engine", async () => {
  const console = fakeConsole(() => ({ greetings: [] }));
  const registry = console.registry();
  const greetings = query(recent, {});
  registry.mount(greetings);
  await Effect.runPromise(AtomRegistry.getResult(registry, greetings));
  assert.equal(console.observers.length, 0);
});

await test("a watched query works where crypto.randomUUID does not, as on a plain-http page", async () => {
  const original: unknown = Reflect.get(crypto, "randomUUID");
  Reflect.set(crypto, "randomUUID", undefined);
  try {
    const console = fakeConsole(() => ({ greetings: [] }));
    const registry = console.registry();
    const greetings = query(recent, {}, [greet]);
    registry.mount(greetings);
    await Effect.runPromise(AtomRegistry.getResult(registry, greetings));
    assert.equal(console.observers.length, 1);
  } finally {
    Reflect.set(crypto, "randomUUID", original);
  }
});

await test("a query's call options reach the console, its timeout in milliseconds", async () => {
  const console = fakeConsole(() => ({ greetings: [] }));
  const registry = console.registry();
  const greetings = query(recent, {}, [], { timeout: "20 seconds" });
  registry.mount(greetings);
  await Effect.runPromise(AtomRegistry.getResult(registry, greetings));
  assert.deepEqual(console.timeouts, [20_000]);
});
