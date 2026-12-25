import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Effect, Layer } from "effect";
import { onTestFinished, test } from "vitest";

import { consolePage, uiContent } from "../src/console-page.ts";
import { call, testLayer } from "../src/index.ts";

const read = (file: string) =>
  call(uiContent("test-worker"), { path: `test-worker/${file}` });

test("a page's modules are offered before its script and served like it, other files not at all", async () => {
  const dist = mkdtempSync(path.join(tmpdir(), "console-page-"));
  onTestFinished(() => {
    rmSync(dist, { recursive: true });
  });
  for (const file of ["page.js", "styles.css", "chart.js", "notes.js"]) {
    writeFileSync(path.join(dist, file), file);
  }
  const offered: unknown[] = [];
  const page = consolePage(pathToFileURL(`${dist}/`), {
    modules: ["chart.js"],
  });
  const [chart, notes] = await Effect.runPromise(
    Effect.all([read("chart.js"), Effect.result(read("notes.js"))]).pipe(
      Effect.provide(
        page.pipe(
          Layer.provideMerge(
            testLayer({
              onObserve: ({ source }) => {
                offered.push(source.args);
              },
            })
          )
        )
      )
    )
  );
  assert.deepEqual(chart, {
    content: "chart.js",
    content_type: "text/javascript",
  });
  assert.equal(notes._tag, "Failure");
  assert.deepEqual(offered, [
    { kind: "module", path: "test-worker/chart.js" },
    { kind: "script", path: "test-worker/page.js" },
    { kind: "style", path: "test-worker/styles.css" },
  ]);
});

test("a console in another namespace is offered the script made for it, and page.js is not served", async () => {
  const dist = mkdtempSync(path.join(tmpdir(), "console-page-"));
  onTestFinished(() => {
    rmSync(dist, { recursive: true });
  });
  for (const file of ["page.js", "pool.js", "styles.css"]) {
    writeFileSync(path.join(dist, file), file);
  }
  const offered: unknown[] = [];
  const page = consolePage(pathToFileURL(`${dist}/`), {
    namespace: "console",
    script: "pool.js",
  });
  const other = await Effect.runPromise(
    Effect.result(read("page.js")).pipe(
      Effect.provide(
        page.pipe(
          Layer.provideMerge(
            testLayer({
              onObserve: ({ source }) => {
                offered.push([source.namespace, source.args?.path]);
              },
            })
          )
        )
      )
    )
  );
  assert.equal(other._tag, "Failure");
  assert.deepEqual(offered, [
    ["console", "test-worker/pool.js"],
    ["console", "test-worker/styles.css"],
  ]);
});
