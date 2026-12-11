// The committed registry (registry/r) is what the shadcn CLI builds from registry/registry.json
// today: a fresh build into a temporary folder holds the same JSON, file for file. The CLI is
// this package's pinned devDependency, so this runs offline.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const committed = path.join(root, "registry", "r");
const cli = fileURLToPath(
  new URL("../node_modules/.bin/shadcn", import.meta.url)
);

/** Every JSON file in `folder`, parsed, by name. */
const files = async (folder: string) => {
  const listed = await readdir(folder);
  const names = listed.toSorted();
  const parsed = await Promise.all(
    names.map(async (name): Promise<[string, unknown]> => [
      name,
      JSON.parse(await readFile(path.join(folder, name), "utf-8")),
    ])
  );
  return Object.fromEntries(parsed);
};

await test("registry/r is the shadcn CLI's build of registry/registry.json", async () => {
  const fresh = await mkdtemp(path.join(tmpdir(), "registry-"));
  try {
    execFileSync(
      cli,
      ["build", "registry/registry.json", "--cwd", root, "--output", fresh],
      { cwd: root, stdio: "pipe" }
    );
    // Compared as JSON: the repository's formatter lays the committed files out its own way.
    assert.deepEqual(
      await files(committed),
      await files(fresh),
      "registry/r is stale: run pnpm --filter shadcn-atoms registry"
    );
  } finally {
    await rm(fresh, { force: true, recursive: true });
  }
});
