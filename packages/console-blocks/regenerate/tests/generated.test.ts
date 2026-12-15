// ../src/generated is the pinned shadcn CLI's own output, unedited: generate.ts runs the CLI
// against ../registry-source, served from this process, and its output must equal the committed
// files byte for byte. Nothing leaves the machine: the registry is on 127.0.0.1, it fetches
// nothing without `record`, and the CLI's package managers are stubs that install nothing.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { test } from "vitest";

import { generated } from "../generate.ts";
import { serveRegistry } from "../registry.ts";

const committed = fileURLToPath(
  new URL("../../src/generated/", import.meta.url)
);
const notice = fileURLToPath(new URL("../LICENSE.md", import.meta.url));

/** Every file under `folder`, by its path there, as text. */
const files = async (folder: string) => {
  const listed = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  });
  const read = await Promise.all(
    listed
      .filter((entry) => entry.isFile())
      .map(async (entry): Promise<[string, string]> => {
        const file = path.join(entry.parentPath, entry.name);
        return [path.relative(folder, file), await readFile(file, "utf-8")];
      })
  );
  return Object.fromEntries(read.toSorted(([a], [b]) => a.localeCompare(b)));
};

test("src/generated is what the pinned shadcn CLI writes from registry-source", async ({
  onTestFinished,
}) => {
  const registry = await serveRegistry();
  onTestFinished(() => {
    registry.close();
  });
  const written = await generated(registry, files);
  const { "LICENSE.md": license, ...rest } = await files(committed);
  assert.deepEqual(
    rest,
    written,
    "src/generated is not the CLI's output: see the README's Regenerate section"
  );
  assert.equal(license, await readFile(notice, "utf-8"));
});
