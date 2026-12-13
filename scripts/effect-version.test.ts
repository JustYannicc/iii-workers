import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { lockedVersions } from "./effect-map/installed.ts";
import {
  lockfileProblems,
  lockfiles,
  lockfileStrays,
  manifests,
  parseManifest,
  pinsIn,
  repinned,
  repositoryVersion,
  strayPins,
} from "./effect-version.ts";

const workspace = (files: Record<string, unknown>) => {
  const at = mkdtempSync(path.join(tmpdir(), "effect-version-"));
  for (const [file, manifest] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(at, file)), { recursive: true });
    writeFileSync(
      path.join(at, file),
      `${JSON.stringify(manifest, null, 2)}\n`
    );
  }
  mkdirSync(path.join(at, "workers"), { recursive: true });
  return at;
};

await test("finds every Effect pin that differs from packages/iii-effect's, and nothing else", (t) => {
  const at = workspace({
    "package.json": { devDependencies: { typescript: "7.0.2" } },
    "packages/iii-effect/package.json": { dependencies: { effect: "4.2.1" } },
    "packages/old/package.json": {
      dependencies: {
        "@effect/opentelemetry": "4.2.0",
        "@effect/language-service": "0.87.5",
        effect: "4.2.0",
        "iii-effect": "workspace:*",
      },
      devDependencies: { "@effect/platform-node": "4.2.1" },
    },
    "workers/fresh/package.json": { dependencies: { effect: "4.2.1" } },
  });
  t.after(() => {
    rmSync(at, { force: true, recursive: true });
  });
  assert.equal(repositoryVersion(at), "4.2.1");
  assert.deepEqual(strayPins(at), [
    {
      file: "packages/old/package.json",
      name: "@effect/opentelemetry",
      version: "4.2.0",
    },
    { file: "packages/old/package.json", name: "effect", version: "4.2.0" },
  ]);
});

/** A lockfile that resolves effect at `version`. */
const lockAt = (version: string) =>
  [
    "packages:",
    `  effect@${version}:`,
    "    resolution: {integrity: sha512-a}",
  ].join("\n");

await test("an example, installed on its own, is held to the same line: its pins and its own lockfile", (t) => {
  const at = workspace({
    "examples/atoms/package.json": {
      dependencies: { "@effect/atom-react": "4.2.0", effect: "4.2.0" },
    },
    "examples/notes/README.md": "no package here",
    "package.json": {},
    "packages/iii-effect/package.json": { dependencies: { effect: "4.2.1" } },
  });
  t.after(() => {
    rmSync(at, { force: true, recursive: true });
  });
  writeFileSync(path.join(at, "pnpm-lock.yaml"), lockAt("4.2.1"));
  writeFileSync(
    path.join(at, "examples/atoms/pnpm-lock.yaml"),
    lockAt("4.2.0")
  );
  assert.deepEqual(manifests(at), [
    "package.json",
    "packages/iii-effect/package.json",
    "examples/atoms/package.json",
  ]);
  assert.deepEqual(lockfiles(at), [
    "pnpm-lock.yaml",
    "examples/atoms/pnpm-lock.yaml",
  ]);
  assert.deepEqual(strayPins(at), [
    {
      file: "examples/atoms/package.json",
      name: "@effect/atom-react",
      version: "4.2.0",
    },
    { file: "examples/atoms/package.json", name: "effect", version: "4.2.0" },
  ]);
  assert.deepEqual(lockfileProblems(at), [
    "examples/atoms/pnpm-lock.yaml:2 names effect@4.2.0; the repository is on 4.2.1. Fix: pnpm effect-version",
  ]);
});

await test("a package that installs on its own is held to the same line: its packages' pins and its lockfile", (t) => {
  const at = workspace({
    "package.json": {},
    "packages/iii-effect/package.json": { dependencies: { effect: "4.2.1" } },
    "packages/vendored/package.json": { devDependencies: { effect: "4.2.1" } },
    "packages/vendored/example/package.json": {
      dependencies: { effect: "4.2.0" },
    },
  });
  t.after(() => {
    rmSync(at, { force: true, recursive: true });
  });
  writeFileSync(path.join(at, "pnpm-lock.yaml"), lockAt("4.2.1"));
  writeFileSync(path.join(at, "packages/vendored/pnpm-workspace.yaml"), "");
  writeFileSync(
    path.join(at, "packages/vendored/pnpm-lock.yaml"),
    lockAt("4.2.0")
  );
  assert.deepEqual(manifests(at), [
    "package.json",
    "packages/iii-effect/package.json",
    "packages/vendored/package.json",
    "packages/vendored/example/package.json",
  ]);
  assert.deepEqual(lockfiles(at), [
    "pnpm-lock.yaml",
    "packages/vendored/pnpm-lock.yaml",
  ]);
  assert.deepEqual(strayPins(at), [
    {
      file: "packages/vendored/example/package.json",
      name: "effect",
      version: "4.2.0",
    },
  ]);
  assert.deepEqual(lockfileProblems(at), [
    "packages/vendored/pnpm-lock.yaml:2 names effect@4.2.0; the repository is on 4.2.1. Fix: pnpm effect-version",
  ]);
});

await test("repins in place, keeping key order and layout", () => {
  const text = `{\n  "dependencies": {\n    "effect": "4.2.0",\n    "evlog": "2.39.0"\n  }\n}\n`;
  const pins = pinsIn("package.json", parseManifest(text), "4.2.1");
  assert.equal(
    repinned(text, pins, "4.2.1"),
    `{\n  "dependencies": {\n    "effect": "4.2.1",\n    "evlog": "2.39.0"\n  }\n}\n`
  );
});

await test("a lockfile that resolves effect at two versions is seen as two", () => {
  const lockfile = [
    "packages:",
    "",
    "  effect@4.2.0:",
    "    resolution: {integrity: sha512-a}",
    "",
    "  effect@4.2.1:",
    "    resolution: {integrity: sha512-b}",
    "",
    "  '@effect/opentelemetry@4.2.1':",
    "    resolution: {integrity: sha512-c}",
  ].join("\n");
  assert.deepEqual(
    [...(lockedVersions(lockfile).get("effect") ?? [])],
    ["4.2.0", "4.2.1"]
  );
});

await test("a lockfile naming another Effect version is caught in an importer, a package key and a peer suffix", () => {
  const lockfile = [
    "importers:",
    "  workers/old:",
    "    dependencies:",
    "      effect:",
    "        specifier: 4.2.1",
    "        version: 4.2.0",
    "      '@effect/language-service':",
    "        specifier: 0.87.5",
    "        version: 0.87.5",
    "      iii-effect:",
    "        specifier: workspace:*",
    "        version: link:../../packages/iii-effect",
    "packages:",
    "  effect@4.2.1:",
    "    resolution: {integrity: sha512-a}",
    "  '@effect/opentelemetry@4.2.0':",
    "    resolution: {integrity: sha512-b}",
    "snapshots:",
    "  evlog@2.39.0(effect@4.1.7)(react@19.3.1):",
    "    dependencies:",
    "      effect: 4.2.1",
  ].join("\n");
  assert.deepEqual(
    lockfileStrays(lockfile, "4.2.1").map(
      ({ line, name, version }) => `${line} ${name}@${version}`
    ),
    ["4 effect@4.2.0", "16 @effect/opentelemetry@4.2.0", "19 effect@4.1.7"]
  );
  assert.deepEqual(
    lockfileStrays(lockfile.replaceAll(/4\.2\.0|4\.1\.7/gu, "4.2.1"), "4.2.1"),
    []
  );
});
