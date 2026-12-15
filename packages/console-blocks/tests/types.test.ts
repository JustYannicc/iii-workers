// types/ is what tsc writes for the generated files now: pages read the blocks through these
// declarations (package.json's exports), so a stale one would type a page against another block.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { test } from "vitest";

import { filesIn, kit, writeDeclarations } from "./declarations.ts";

test("types/ is what tsc writes from src/generated", async ({
  onTestFinished,
}) => {
  const folder = await mkdtemp(path.join(tmpdir(), "console-blocks-types-"));
  onTestFinished(async () => {
    await rm(folder, { force: true, recursive: true });
  });
  // Starts tsc in a process of its own, on purpose: the declarations are tsc's output, which is
  // what this test holds types/ to, and TypeScript 7's compiler is a native binary with no API
  // to call in-process.
  await writeDeclarations(folder);
  const [written, { "LICENSE.md": license, ...committed }] = await Promise.all([
    filesIn(folder),
    filesIn(path.join(kit, "types")),
  ]);
  // The declarations carry the generated files' code, so its licence notices go with them.
  const notices = await readFile(
    path.join(kit, "src/generated/LICENSE.md"),
    "utf-8"
  );
  assert.ok(license?.endsWith(notices.slice(notices.indexOf("\n"))) === true);
  assert.deepEqual(
    committed,
    written,
    "types/ is stale: run `pnpm --filter console-blocks types`"
  );
});
