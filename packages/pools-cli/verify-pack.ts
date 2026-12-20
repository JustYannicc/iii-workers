// Inspect the archive pnpm produced without extracting files or loading either bin.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";

import { parse } from "@babel/parser";
import traverse from "@babel/traverse";
import { Schema } from "effect";
import { isMap, isSeq, parseAllDocuments } from "yaml";

const local = (file: string) =>
  readFileSync(path.join(import.meta.dirname, file));
const decodeManifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
);
const pins = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.String)
);
const source = decodeManifest(local("package.json").toString());
const bins = { pools: "dist/pools.js", "pools-tools-hook": "dist/hook.js" };
const counter = "dist/counter.mjs";
const notice = "dist/effect-LICENSE";

const externalImports = (code: string, required: string) => {
  const found = new Set<string>();
  const record = (name: string) => {
    // createRequire can be aliased or called inline. No bundle needs it.
    assert.ok(
      name !== "module" && name !== "node:module",
      "unexpected module loader"
    );
    found.add(name);
  };
  traverse(parse(code, { sourceType: "module" }), {
    ImportDeclaration({ node }) {
      record(node.source.value);
    },
    ExportNamedDeclaration({ node }) {
      if (node.source) {
        record(node.source.value);
      }
    },
    ExportAllDeclaration({ node }) {
      record(node.source.value);
    },
    ImportExpression({ node }) {
      assert.ok(node.source.type === "StringLiteral", "computed import");
      record(node.source.value);
    },
    CallExpression({ node }) {
      if (node.callee.type === "Identifier") {
        assert.ok(
          !["require", "__require"].includes(node.callee.name),
          "unexpected require in ESM"
        );
      }
    },
  });
  assert.ok(found.has(required), `missing import ${required}`);
  return new Set([...found].filter((name) => !isBuiltin(name)));
};

// These three packages have no further runtime dependencies except the native
// bindings. Require a fresh look at the graph when an upgrade changes that.
export const verifyLock = (text: string) => {
  const docs = parseAllDocuments(text);
  for (const doc of docs) {
    assert.deepEqual(doc.errors, []);
  }
  const importer = ["importers", "packages/pools-cli"];
  const lock = docs.find((doc) => doc.hasIn(importer));
  assert.ok(lock !== undefined, "missing pools-cli lock entry");
  const check = (id: string, snapshot: Schema.Json) => {
    const resolution = lock.getIn(["packages", id, "resolution"]);
    assert.ok(isMap(resolution), id);
    const integrity = Schema.decodeUnknownSync(Schema.String)(
      resolution.get("integrity")
    );
    assert.match(integrity, /^sha512-[A-Za-z0-9+/]{86}==$/u, id);
    assert.deepEqual(resolution.toJSON(), { integrity }, id);
    const entry = lock.getIn(["snapshots", id]);
    assert.ok(isMap(entry), id);
    assert.deepEqual(entry.toJSON(), snapshot, id);
  };
  for (const [name, version] of Object.entries(pins(source.dependencies))) {
    const id = `${name}@${version}`;
    const installed = decodeManifest(
      local(`node_modules/${name}/package.json`).toString()
    );
    assert.equal(installed.name, name);
    assert.equal(installed.version, version, id);
    const direct = lock.getIn([...importer, "dependencies", name]);
    assert.ok(isMap(direct), id);
    assert.deepEqual(direct.toJSON(), { specifier: version, version }, id);
    assert.deepEqual(installed.dependencies ?? {}, {}, id);
    assert.deepEqual(installed.peerDependencies ?? {}, {}, id);
    if (name !== "@napi-rs/keyring") {
      assert.deepEqual(installed.optionalDependencies ?? {}, {}, id);
      check(id, {});
      continue;
    }
    const bindings = pins(installed.optionalDependencies);
    check(id, { optionalDependencies: bindings });
    assert.equal(Object.keys(bindings).length, 12, "keyring platform count");
    for (const [binding, pin] of Object.entries(bindings)) {
      assert.equal(pin, version, binding);
      const native = `${binding}@${pin}`;
      check(native, { optional: true });
      const [os, cpu, abi] = binding
        .slice("@napi-rs/keyring-".length)
        .split("-");
      const selector = (key: string): readonly string[] => {
        const value = lock.getIn(["packages", native, key]);
        assert.ok(isSeq(value), native);
        return Schema.decodeUnknownSync(Schema.Array(Schema.String))(
          value.toJSON()
        );
      };
      assert.deepEqual(selector("os"), [os], native);
      assert.deepEqual(selector("cpu"), [cpu], native);
      // The ARM hard-float package has no libc selector in the lock.
      if (abi === "gnu" || abi === "musl") {
        assert.deepEqual(
          selector("libc"),
          [abi === "gnu" ? "glibc" : "musl"],
          native
        );
      }
    }
  }
};

// pnpm rewrites workspace devDependencies and removes prepack. Neither is
// installed by consumers. Reject install hooks even when checking an older pack.
const runtime = ({
  scripts,
  devDependencies: _dev,
  ...rest
}: Readonly<Record<string, Schema.Json>>) => {
  for (const field of [
    "optionalDependencies",
    "peerDependencies",
    "bundleDependencies",
    "bundledDependencies",
  ]) {
    assert.ok(
      !Object.hasOwn(rest, field),
      `unchecked dependency field ${field}`
    );
  }
  for (const key of Object.keys(pins(scripts ?? {}))) {
    assert.ok(
      ["build", "test", "typecheck", "prepack", "verify:pack"].includes(key),
      `unexpected script ${key}`
    );
  }
  return rest;
};

export const verifyContents = (
  names: readonly string[],
  listing: readonly string[],
  read: (name: string) => Buffer
) => {
  assert.equal(listing.length, names.length);
  assert.ok(
    listing.every((line) => line.startsWith("-")),
    "expected regular files"
  );
  assert.deepEqual(
    names.toSorted(),
    [
      "package.json",
      "README.md",
      "LICENSE",
      ...Object.values(bins),
      counter,
      notice,
    ]
      .map((name) => `package/${name}`)
      .toSorted(),
    "packed files"
  );
  const packed = decodeManifest(read("package.json").toString());
  assert.deepEqual(runtime(packed), runtime(source), "packed manifest");
  assert.deepEqual(packed.bin, bins, "bin paths");
  for (const bin of Object.values(bins)) {
    assert.ok(
      listing[names.indexOf(`package/${bin}`)]?.startsWith("-rwxr-xr-x") ===
        true,
      `mode of ${bin}`
    );
    assert.ok(
      read(bin).toString().startsWith("#!/usr/bin/env node\n"),
      `shebang of ${bin}`
    );
  }
  assert.ok(read("LICENSE").equals(local("../../LICENSE")), "package license");
  assert.ok(
    read(notice).equals(local("node_modules/effect/LICENSE")),
    "Effect license"
  );
  const dependencies = ["@napi-rs/keyring", "effect", "jsonc-parser"];
  assert.deepEqual(
    Object.keys(pins(packed.dependencies)).toSorted(),
    dependencies,
    "runtime dependencies"
  );
  assert.deepEqual(
    externalImports(read(bins.pools).toString(), "node:sqlite"),
    new Set([...dependencies, "effect/Schema"]),
    "CLI imports"
  );
  const hook = read(bins["pools-tools-hook"]).toString();
  assert.equal(
    externalImports(hook, "node:child_process").size,
    0,
    "external hook import"
  );
  assert.equal(
    externalImports(read(counter).toString(), "node:sqlite").size,
    0,
    "external counter import"
  );
};

export const verifyPack = (archive: string) => {
  const file = path.resolve(archive);
  const listing = execFileSync("tar", ["-tvzf", file], { encoding: "utf-8" })
    .trimEnd()
    .split("\n");
  const names = execFileSync("tar", ["-tzf", file], { encoding: "utf-8" })
    .trimEnd()
    .split("\n");
  const read = (name: string) =>
    execFileSync("tar", ["-xzOf", file, `package/${name}`]);
  verifyContents(names, listing, read);
};

if (import.meta.main) {
  const archive = process.argv.at(2);
  assert.ok(
    archive !== undefined && archive.length > 0,
    "Usage: pnpm verify:pack <archive.tgz>"
  );
  verifyPack(archive);
  verifyLock(local("../../pnpm-lock.yaml").toString());
  process.stdout.write(
    "Verified packed files, runtime imports and locked dependencies.\n"
  );
}
