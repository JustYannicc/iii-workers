// The worker starts on its defaults, where no folder is set, and reads the stored settings a moment
// later. The first look at the bin waits for them: the next one is an hour away.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import nodePath from "node:path";

import { Effect, Layer } from "effect";
import { call, testLayer, waitFor } from "iii-effect";
import { test } from "vitest";

import { binLayer } from "../src/bin.ts";
import { edit, list, read } from "../src/contracts.ts";
import { settings } from "../src/settings.ts";
import { gitIn, holding, ok, vault } from "./vault-run.ts";

test("a worker that starts finishes the erasing the one before it began", async () => {
  const root = await vault({ "Plan.md": "hunter1\n" });
  await ok(root, call(list, {}));
  const { revision } = await ok(root, call(read, { path: "Plan" }));
  const old = gitIn(root, "rev-parse", "main:Plan.md");
  await ok(root, call(edit, { content: "plan\n", path: "Plan", revision }));
  // The list is written before a text is taken: this one was cut short in between.
  await writeFile(
    nodePath.join(root, ".git", "obsidian-erased"),
    `${old} ${new Date().toISOString()}\n`
  );
  const text = nodePath.join(
    root,
    ".git/objects",
    old.slice(0, 2),
    old.slice(2)
  );
  assert.ok(existsSync(text));
  let asked = 0;
  const worker = binLayer.pipe(
    Layer.provide(settings.layer),
    Layer.provide(
      testLayer({
        intercept: ({ functionId }, proceed) => {
          if (functionId === "configuration::ensure") {
            return Effect.succeed({ action: "preserved" });
          }
          if (functionId === "configuration::get") {
            asked += 1;
            return Effect.succeed({
              id: "notes-start",
              value: { folder: root },
            }).pipe(Effect.delay("200 millis"));
          }
          return proceed;
        },
        name: "notes-start",
      })
    )
  );
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* startAndWait() {
        yield* Layer.build(worker);
        yield* waitFor("the text to be gone", () => !existsSync(text), {
          seen: () => ({ asked }),
        });
      })
    )
  );
  assert.equal(holding(root, "hunter1"), 0);
});
