// The console page: its state (ui/src/state.ts) read as atoms over an in-memory console client,
// and its files served to the console by consolePage, as the console asks for them.
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { Effect, Layer, Schema } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { call, consolePage, testLayer, uiContent } from "iii-effect";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";

import manifest from "../package.json" with { type: "json" };
import { greet } from "../src/contracts.ts";
import { name, preview, welcomeName } from "../ui/src/state.ts";

await test("the preview greets the name, and greets again when the greeting changes in settings", async () => {
  let word = "Hello";
  const console = fakeConsole((_id, payload) => ({
    message: `${word}, ${Schema.decodeUnknownSync(greet.input)(payload).name}`,
  }));
  const registry = console.registry();
  // The name is typed before the preview shows, so the debounce has nothing to wait for.
  registry.mount(name);
  registry.set(name, "Ada");
  registry.mount(preview);
  assert.deepEqual(
    await Effect.runPromise(AtomRegistry.getResult(registry, preview)),
    { message: "Hello, Ada" }
  );
  word = "Hi";
  await console.fire("greeter::on-config-change");
  const after = await Effect.runPromise(
    AtomRegistry.getResult(registry, preview, { suspendOnWaiting: true })
  );
  assert.equal(after.message, "Hi, Ada");
});

await test("welcoming a blank name fails with the contract's BlankName", async () => {
  const console = fakeConsole(() => {
    throw typedFailure("greeter::welcome", { _tag: "BlankName", given: "" });
  });
  const registry = console.registry();
  registry.mount(welcomeName);
  registry.set(welcomeName, { name: "" });
  const error = await Effect.runPromise(
    Effect.flip(AtomRegistry.getResult(registry, welcomeName))
  );
  assert.equal(error._tag, "BlankName");
});

await test("consolePage hands the console the built page, and refuses any other path", async () => {
  const dist = await mkdtemp(path.join(tmpdir(), "greeter-ui-"));
  await writeFile(path.join(dist, "page.js"), "export default () => {}");
  await writeFile(path.join(dist, "styles.css"), "");
  const worker = consolePage(pathToFileURL(`${dist}/`)).pipe(
    Layer.provideMerge(testLayer({ name: manifest.name }))
  );
  const contract = uiContent(manifest.name);
  const { page, other } = await Effect.runPromise(
    Effect.gen(function* readPage() {
      return {
        other: yield* Effect.flip(call(contract, { path: "greeter/x.js" })),
        page: yield* call(contract, { path: "greeter/page.js" }),
      };
    }).pipe(Effect.provide(worker))
  );
  assert.deepEqual(page, {
    content: "export default () => {}",
    content_type: "text/javascript",
  });
  assert.equal(other._tag, "UiAssetMissing");
});
