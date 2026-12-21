import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { Effect, Layer, Schema } from "effect";
import { test } from "vitest";

import { settingsContent } from "../src/console-page.ts";
import {
  call,
  defineSettings,
  testLayer,
  UiAssetMissing,
} from "../src/index.ts";

const name = "test-worker";
const asset = `${name}/settings.js`;
const read = async (form?: URL, path = asset) => {
  const settings = defineSettings({
    description: "Test settings",
    schema: Schema.Struct({}),
    ...(form && { form }),
  });
  return await Effect.runPromise(
    call(settingsContent(name), { path }).pipe(
      Effect.provide(
        settings.layer.pipe(Layer.provideMerge(testLayer({ name })))
      ),
      Effect.result
    )
  );
};

test("a built form replaces the entire generated module at the same asset path", async () => {
  const form = new URL("fixtures/settings.js", import.meta.url);
  const result = await read(form);
  assert.equal(result._tag, "Success");
  assert.deepEqual(result.success, {
    content: await readFile(form, "utf-8"),
    content_type: "text/javascript",
  });
  const wrongPath = await read(form, `${name}/page.js`);
  assert.equal(wrongPath._tag, "Failure");
  assert.ok(wrongPath.failure instanceof UiAssetMissing);
});

test("workers without a custom form still register the shared form", async () => {
  const result = await read();
  assert.equal(result._tag, "Success");
  assert.ok(
    result.success.content.endsWith(
      'export default host => registerSettings(host, "test-worker");'
    )
  );
});
