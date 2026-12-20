import { readFileSync } from "node:fs";

import { Schema } from "effect";
import { expect, it } from "vitest";

import { verifyContents, verifyLock } from "../verify-pack.ts";

const shebang = "#!/usr/bin/env node\n";
const main = `${shebang}import "node:sqlite";
import "effect";
import "effect/Schema";
import "jsonc-parser";
await import("@napi-rs/keyring");
throw new Error("must never execute");`;
const hook = `${shebang}import "node:child_process";`;
const counter = 'import "node:sqlite";';
const manifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
)(readFileSync("package.json", "utf-8"));

const check = (changes: Record<string, string> = {}, mode = 0o755) => {
  const files = new Map(
    Object.entries({
      "package.json": JSON.stringify(manifest),
      "README.md": "Example",
      LICENSE: readFileSync("../../LICENSE"),
      "dist/effect-LICENSE": readFileSync("node_modules/effect/LICENSE"),
      "dist/pools.js": main,
      "dist/hook.js": hook,
      "dist/counter.mjs": counter,
      ...changes,
    })
  );
  const names = [...files.keys()];
  verifyContents(
    names.map((name) => `package/${name}`),
    names.map((name) =>
      name === "dist/pools.js" && mode === 0o644 ? "-rw-r--r--" : "-rwxr-xr-x"
    ),
    (name) => Buffer.from(files.get(name) ?? "")
  );
};

it("reads a pack without executing its bins", () => {
  expect(() => {
    check();
  }).not.toThrow();
});

it("rejects an extra file, a broken bin or changed notices", () => {
  expect(() => {
    check({ "extra.txt": "" });
  }).toThrow("packed files");
  expect(() => {
    check({}, 0o644);
  }).toThrow("mode of dist/pools.js");
  expect(() => {
    check({ "dist/hook.js": "void 0" });
  }).toThrow("shebang");
  expect(() => {
    check({ LICENSE: "" });
  }).toThrow("package license");
  expect(() => {
    check({ "dist/effect-LICENSE": "" });
  }).toThrow("Effect license");
});

it("checks the packed runtime contract independently of workspace resolution", () => {
  for (const change of [
    { bin: {} },
    { dependencies: {} },
    { type: "commonjs" },
  ]) {
    expect(() => {
      check({ "package.json": JSON.stringify({ ...manifest, ...change }) });
    }).toThrow("packed manifest");
  }
});

it("rejects dependency fields outside the checked graph before comparing manifests", () => {
  for (const field of [
    "optionalDependencies",
    "peerDependencies",
    "bundledDependencies",
    "bundleDependencies",
  ]) {
    expect(() => {
      check({
        "package.json": JSON.stringify({
          ...manifest,
          [field]: { extra: "*" },
        }),
      });
    }).toThrow(`unchecked dependency field ${field}`);
  }
});

it("rejects aliased and inline CommonJS loaders", () => {
  for (const code of [
    'import { createRequire as loader } from "module"; const load = loader(import.meta.url); load("extra");',
    'import { createRequire } from "node:module"; createRequire(import.meta.url)("extra");',
  ]) {
    expect(() => {
      check({ "dist/hook.js": hook + code });
    }).toThrow("unexpected module loader");
  }
});

it("catches unbundled imports, including re-exports and dynamic imports", () => {
  expect(() => {
    check({ "dist/pools.js": main.replace("@napi-rs/keyring", "unknown") });
  }).toThrow("CLI imports");
  expect(() => {
    check({ "dist/pools.js": `${main}import(name)` });
  }).toThrow("computed import");
  expect(() => {
    check({ "dist/hook.js": `${hook}require("extra")` });
  }).toThrow("unexpected require");
  expect(() => {
    check({ "dist/counter.mjs": `${counter}export * from "effect"` });
  }).toThrow("external counter import");
});

it("checks the native bindings even for other platforms", () => {
  const text = readFileSync("../../pnpm-lock.yaml", "utf-8");
  expect(() => {
    verifyLock(text);
  }).not.toThrow();
  expect(() => {
    verifyLock(text.replaceAll("@napi-rs/keyring-linux-arm64-musl", "missing"));
  }).toThrow("@napi-rs/keyring@");
  expect(() => {
    verifyLock(text.replaceAll("libc: [musl]", "libc: [glibc]"));
  }).toThrow("@napi-rs/keyring-linux-");
});
