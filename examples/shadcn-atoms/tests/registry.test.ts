// The committed registry (registry/r) is what the shadcn CLI builds from registry/registry.json
// today: a fresh build into a temporary folder holds the same files, byte for byte. The CLI is
// this package's pinned devDependency, so this runs offline. An example of the registry format:
// nothing here is published.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const committed = path.join(root, "registry", "r");
const cli = fileURLToPath(
  new URL("../node_modules/.bin/shadcn", import.meta.url)
);

/** Every file in `folder`, as text, by name. */
const files = async (folder: string) => {
  const listed = await readdir(folder);
  const names = listed.toSorted();
  const read = await Promise.all(
    names.map(async (name): Promise<[string, string]> => [
      name,
      await readFile(path.join(folder, name), "utf-8"),
    ])
  );
  return Object.fromEntries(read);
};

await test("registry/r is the shadcn CLI's build of registry/registry.json", async () => {
  const fresh = await mkdtemp(path.join(tmpdir(), "registry-"));
  try {
    execFileSync(
      cli,
      ["build", "registry/registry.json", "--cwd", root, "--output", fresh],
      { cwd: root, stdio: "pipe" }
    );
    // Byte for byte: the repository's formatter leaves registry/r as the CLI writes it.
    assert.deepEqual(
      await files(committed),
      await files(fresh),
      "registry/r is stale: run pnpm registry"
    );
  } finally {
    await rm(fresh, { force: true, recursive: true });
  }
});
