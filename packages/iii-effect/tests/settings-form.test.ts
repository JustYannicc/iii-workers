import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { Effect, Layer, Schema } from "effect";
import { ICONS, logoOf } from "service-logos";
import { test } from "vitest";

import { settingsContent } from "../src/console-page.ts";
import { setFailureWireModeForTests } from "../src/failure-wire-mode.ts";
import {
  CallFailed,
  call,
  defineSettings,
  testLayer,
  UiAssetMissing,
} from "../src/index.ts";

const name = "test-worker";
const asset = `${name}/settings.js`;
const read = async (form?: URL, path = asset, worker = name) => {
  const settings = defineSettings({
    description: "Test settings",
    schema: Schema.Struct({}),
    ...(form && { form }),
  });
  return await Effect.runPromise(
    call(settingsContent(worker), { path }).pipe(
      Effect.provide(
        settings.layer.pipe(Layer.provideMerge(testLayer({ name: worker })))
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

test("a missing settings asset with no detail withholds the supplied path", async () => {
  const restore = setFailureWireModeForTests("redacted");
  try {
    const result = await read(undefined, "synthetic-slot");
    assert.ok(
      result._tag === "Failure" && result.failure instanceof CallFailed
    );
    assert.equal(result.failure.code, "redacted_failure");
    assert.match(result.failure.message, /UiAssetMissing/u);
    assert.equal(result.failure.message.includes("synthetic-slot"), false);
  } finally {
    restore();
  }
});

// The plug is the form's own, for a worker without a mark.
for (const [worker, marks] of [
  ["todoist", ["own-service", "todoist"]],
  ["test-worker", ["own-service"]],
] as const) {
  test(`${worker} registers the shared form with its own mark and no other`, async () => {
    const result = await read(undefined, `${worker}/settings.js`, worker);
    assert.equal(result._tag, "Success");
    const { content } = result.success;
    assert.ok(
      content.endsWith(
        `export default host => registerSettings(host, ${JSON.stringify(worker)}, ${JSON.stringify({ logo: logoOf(worker) })});`
      )
    );
    const carried = Object.entries(ICONS)
      .filter(([, icon]) => content.includes(icon.path))
      .map(([slug]) => slug);
    assert.deepEqual(carried.toSorted(), marks);
    assert.match(content, /Copyright \(c\) 2022 Pablo Hdez/u);
  });
}
