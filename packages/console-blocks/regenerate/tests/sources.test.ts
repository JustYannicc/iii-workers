// registry-source holds only what the free registries serve, and nothing in it sends the CLI
// anywhere else: every item is one the registry server would serve, and every item it depends on
// is a shadcn component by name or an item of one of the two registries, which the server points
// back at itself.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { test } from "vitest";

import { source, upstreams } from "../registry.ts";

/** Every JSON file of registry-source, by its path there. */
const items = async () => {
  const entries = await readdir(source, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) =>
      path.relative(source, path.join(entry.parentPath, entry.name))
    );
};

/** Whether `file`, as `<prefix>/<path>`, is one the registry server serves. */
const served = (file: string) => {
  const [prefix = "", ...rest] = file.split(path.sep);
  const wanted = rest.join("/");
  return (
    (prefix === "dashboardblocks" &&
      upstreams.dashboardblocks.allowed.test(wanted)) ||
    (prefix === "shadcn" && upstreams.shadcn.allowed.test(wanted))
  );
};

const dependenciesOf = (text: string): readonly string[] => {
  const item: unknown = JSON.parse(text);
  if (
    typeof item !== "object" ||
    item === null ||
    !("registryDependencies" in item) ||
    !Array.isArray(item.registryDependencies)
  ) {
    return [];
  }
  return item.registryDependencies.map(String);
};

test("registry-source holds nothing but those items and its licence notice", async () => {
  const entries = await readdir(source, {
    recursive: true,
    withFileTypes: true,
  });
  const others = entries
    .filter((entry) => entry.isFile() && !entry.name.endsWith(".json"))
    .map((entry) =>
      path.relative(source, path.join(entry.parentPath, entry.name))
    );
  assert.deepEqual(others, ["LICENSE.md"]);
});

test("registry-source holds only items the free registries serve", async () => {
  const files = await items();
  assert.ok(files.length > 0);
  assert.deepEqual(
    files.filter((file) => !served(file)),
    []
  );
});

test("an item depends only on shadcn's components by name and on the free registry's items", async () => {
  const free = `${upstreams.dashboardblocks.origin}base/`;
  const files = await items();
  const texts = await Promise.all(
    files.map(async (file) => await readFile(path.join(source, file), "utf-8"))
  );
  const elsewhere = texts
    .flatMap(dependenciesOf)
    .filter(
      (dependency) =>
        !/^[a-z0-9-]+$/u.test(dependency) && !dependency.startsWith(free)
    );
  assert.deepEqual(elsewhere, []);
});
