// The console page: its state (ui/src/state.ts) read as atoms over an in-memory console client,
// and its files served to the console by consolePage, as the console asks for them.
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Effect, Layer } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { call, consolePage, testLayer, uiContent } from "iii-effect";
import { fakeConsole } from "iii-effect-ui/testing";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { entries, phrases } from "../ui/src/state.ts";

const entry = (word: string) => ({
  added_at: "2026-12-20T10:00:00.000Z",
  replaces: [],
  source: "him",
  status: "active",
  uses: 0,
  word,
});

test("the list reads again whenever the dictionary changes, wherever it was changed", async () => {
  let words = ["Signalbox"];
  const console = fakeConsole(() => ({
    entries: words.map(entry),
    unchanged: false,
    version: words.length,
  }));
  const registry = console.registry();
  registry.mount(entries);
  const first = await Effect.runPromise(
    AtomRegistry.getResult(registry, entries)
  );
  assert.deepEqual(
    first.entries.map((listed) => listed.word),
    ["Signalbox"]
  );
  words = ["Signalbox", "T3"];
  // A device's suggestion, say: the worker raises its event, and the page reads again.
  await console.fire("dictionary::on-change");
  const after = await Effect.runPromise(
    AtomRegistry.getResult(registry, entries, { suspendOnWaiting: true })
  );
  assert.equal(after.version, 2);
});

test("what is heard as is typed as phrases separated by commas", () => {
  assert.deepEqual(phrases(" signal box,, single box ,"), [
    "signal box",
    "single box",
  ]);
});

test("consolePage hands the console the built page, and refuses any other path", async () => {
  const dist = await mkdtemp(path.join(tmpdir(), "dictionary-ui-"));
  await writeFile(path.join(dist, "page.js"), "export default () => {}");
  await writeFile(path.join(dist, "styles.css"), "");
  const worker = consolePage(pathToFileURL(`${dist}/`)).pipe(
    Layer.provideMerge(testLayer({ name: manifest.name }))
  );
  const contract = uiContent(manifest.name);
  const { other, page } = await Effect.runPromise(
    Effect.gen(function* readPage() {
      return {
        other: yield* Effect.flip(call(contract, { path: "dictionary/x.js" })),
        page: yield* call(contract, { path: "dictionary/page.js" }),
      };
    }).pipe(Effect.provide(worker))
  );
  assert.equal(page.content, "export default () => {}");
  assert.equal(other._tag, "UiAssetMissing");
});
