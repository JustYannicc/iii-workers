// What this package copies from the pinned commit, and how a copy is proven to be that commit's.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";

/** The package's folder. */
export const packageDir = path.resolve(import.meta.dirname, "..");
/** Where the pinned files live, under the paths they have in the upstream repository. */
export const upstreamDir = path.join(packageDir, "upstream");
export const pinFile = path.join(packageDir, "pin.json");

/**
 * The upstream paths copied, folders whole: the adapter, the core it builds against (its source,
 * and the two test helpers the adapter's tests import), the build scripts both packages run, the
 * budget file one adapter test reads, and the licence.
 */
export const PATHS = [
  "LICENSE",
  "tsconfig.base.json",
  "packages/core/README.md",
  "packages/core/package.json",
  "packages/core/tsconfig.json",
  "packages/core/tsconfig.test.json",
  "packages/core/src",
  "packages/core/test/after-mount.ts",
  "packages/core/test/after-mount.cases.ts",
  "packages/effect",
  "scripts/build",
  "scripts/tsgo.mjs",
  "scripts/typescript7/package.json",
  "tests/perf/budgets.ts",
] as const;

/** pin.json: the repository and commit, and each copied file's git blob id at that commit. */
export const PinJson = Schema.Struct({
  repository: Schema.String,
  commit: Schema.String,
  files: Schema.Record(Schema.String, Schema.String),
});
export type Pin = typeof PinJson.Type;

export const readPin = (): Pin =>
  Schema.decodeUnknownSync(Schema.fromJsonString(PinJson))(
    readFileSync(pinFile, "utf-8")
  );

/** The id git gives a file's content: sha1 of `blob <size>\0<content>`. */
export const blobId = (content: Buffer): string =>
  createHash("sha1")
    .update(`blob ${content.length}\0`)
    .update(content)
    .digest("hex");

/** Folders a build or an install adds under upstream/, which are not the pin's. */
const GENERATED = new Set(["node_modules", "dist"]);

/** Every file under upstream/, by its upstream path, leaving out what a build or install adds. */
export const vendoredFiles = (dir = upstreamDir, prefix = ""): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      return GENERATED.has(entry.name)
        ? []
        : vendoredFiles(path.join(dir, entry.name), relative);
    }
    return [relative];
  });
