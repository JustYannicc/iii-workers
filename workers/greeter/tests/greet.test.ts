import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, serve, testLayer, viewFiles, viewReader } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { BlankName, greet, shout, welcome } from "../src/contracts.ts";
import { greetLive, shoutLive, welcomeLive } from "../src/greet.ts";
import { settings } from "../src/settings.ts";

// Serve the worker's functions on a test worker, call them as another worker would, and read
// the wide events they leave.
const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  greeting = "Hello"
) => {
  const events: WideEvent[] = [];
  const worker = serve(greetLive, welcomeLive, shoutLive).pipe(
    Layer.provide(settings.of({ greeting })),
    Layer.provide(viewFiles(new URL("../views/", import.meta.url))),
    Layer.provideMerge(
      testLayer({
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
  return { events, result };
};

await test("greets the given name and records it on the wide event", async () => {
  const { events, result } = await run(call(greet, { name: "Ada" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { message: "Hello, Ada" });
  assert.deepEqual(events[0]?.greeting, { name: "Ada", word: "Hello" });
});

await test("greets with the greeting word from the settings", async () => {
  const { result } = await run(call(greet, { name: "Ada" }), "Hi");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { message: "Hi, Ada" });
});

await test("fails with BlankName for a blank name", async () => {
  const { result } = await run(call(greet, { name: "  " }));
  assert.ok(result._tag === "Failure" && result.failure instanceof BlankName);
});

await test("welcome greets through greet: two events, one trace, the name on both", async () => {
  const { events, result } = await run(call(welcome, { name: "Ada" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { message: "Hello, Ada, welcome aboard" });
  const [inner, outer] = events;
  assert.equal(inner?.action, "greeter::greet");
  assert.equal(outer?.action, "greeter::welcome");
  assert.equal(inner?.traceId, outer?.traceId);
  assert.deepEqual(outer?.welcome, { greeted: true, name: "Ada" });
});

await test("welcome passes BlankName on, typed, with no stack in either event", async () => {
  const { events, result } = await run(call(welcome, { name: "" }));
  assert.ok(result._tag === "Failure" && result.failure instanceof BlankName);
  assert.equal(events.length, 2);
  for (const event of events) {
    assert.equal(event.failure, "BlankName");
    assert.equal(JSON.stringify(event).includes("stack"), false);
  }
});

await test("shout puts the message in capitals", async () => {
  const { result } = await run(call(shout, { message: "Hello, Ada" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { message: "HELLO, ADA" });
});

await test("the worker hands out greet's view, which calls greeter::shout", async () => {
  const { result } = await run(
    call(viewReader(manifest.name), {
      uri: `ui://${manifest.name}/greet.html`,
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.mimeType, "text/html;profile=mcp-app");
  assert.ok(result.success.text.includes("iiiView()"));
  assert.ok(result.success.text.includes(`view.call("${shout.id}"`));
});
