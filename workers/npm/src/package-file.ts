// The .tgz a release goes out as: read whole from iii's storage worker, held against what the
// person approved, and turned into the document npm's registry takes. The archive is read in
// memory and never unpacked, so nothing in it can name a file of this machine: npm's own
// package.json reader follows a .git/HEAD it finds on disk, wherever that points.
import { createHash } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";

import PackageJson from "@npmcli/package-json";
import { Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import { Parser } from "tar/core";

import { PackageRefused } from "./contracts.ts";
import type { publishPackage } from "./contracts.ts";

type Release = typeof publishPackage.input.Type;

// iii's storage worker, as far as this worker uses it
// (https://github.com/iii-hq/workers/tree/main/storage). One call returns at most 10 MiB.
export const getObject = defineFunction({
  description: "Read one complete object (iii's storage worker).",
  id: "storage::getObject",
  input: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  output: Schema.Struct({
    body_base64: Schema.String,
    length: Schema.Int,
    offset: Schema.Int,
    size: Schema.Int,
  }),
});

/** The most a package may unpack to, so a small file cannot fill the worker's memory. */
const MOST_UNPACKED = 100 * 1024 * 1024;

const Text = Schema.Record(Schema.String, Schema.String);

/** The parts of a package.json that decide whether, where and as what it may be published. */
const Manifest = Schema.Struct({
  description: Schema.optionalKey(Schema.String),
  directories: Schema.optionalKey(
    Schema.Struct({ bin: Schema.optionalKey(Schema.String) })
  ),
  name: Schema.String,
  packageExtensions: Schema.optionalKey(Schema.Unknown),
  private: Schema.optionalKey(Schema.Unknown),
  publishConfig: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Unknown)
  ),
  version: Schema.String,
});

const refused = (reason: string) => new PackageRefused({ reason });

const NPM_REGISTRY = /^https:\/\/registry\.npmjs\.org\/?$/u;

const digest = (algorithm: "sha1" | "sha512", bytes: Uint8Array) =>
  createHash(algorithm).update(bytes);

const unzip = promisify(gunzip);

/** A package's files as npm packs them: their paths in the package, and the text of a few. */
interface Contents {
  readonly paths: readonly string[];
  readonly texts: ReadonlyMap<string, string>;
}

const README = /^readme(?:\.[^/]*)?$/iu;
const MARKDOWN = /\.m?a?r?k?d?o?w?n?$/iu;

/** Read the archive in memory: npm takes the first folder off every path, whatever its name. */
const readArchive = async (bytes: Uint8Array): Promise<Contents> => {
  const parser = new Parser({ strict: true });
  parser.push(await unzip(bytes, { maxOutputLength: MOST_UNPACKED }));
  parser.end();
  const paths: string[] = [];
  const texts = new Map<string, string>();
  let at = "";
  let parts: Uint8Array[] = [];
  for (
    let event = parser.next();
    event !== undefined && event.type !== "end";
    event = parser.next()
  ) {
    if (event.type === "entry") {
      const { path: named, type } = event.entry;
      const isFile = type === "File" || type === "OldFile";
      // A link or a folder holds nothing to publish a manifest from; npm packs neither.
      at = isFile ? named.split("/").slice(1).join("/") : "";
      parts = [];
      if (isFile) {
        paths.push(at);
      }
    } else if (at === "package.json" || README.test(at)) {
      if (event.type === "body") {
        parts.push(event.data);
      } else {
        texts.set(at, Buffer.concat(parts).toString("utf-8"));
      }
    }
  }
  return { paths, texts };
};

/** The readme npm's site shows: a markdown one first, else a bare README. */
const readmeOf = ({ texts }: Contents) => {
  const names = [...texts.keys()].filter((name) => README.test(name));
  const name =
    names.find((each) => MARKDOWN.test(each)) ??
    names.find((each) => each.endsWith("README"));
  return name === undefined
    ? { readme: "ERROR: No README data found!" }
    : { readme: texts.get(name) ?? "", readmeFilename: name };
};

/** The commands of a package that names a folder of them (`directories.bin`). */
const binsOf = ({ paths }: Contents, folder: string) => {
  const under = `${path.posix.join("/", folder).slice(1)}/`;
  return Object.fromEntries(
    paths
      .filter((each) => each.startsWith(under))
      .map((each) => [path.posix.basename(each), each])
  );
};

// npm's own steps for a manifest it publishes, those that read the package's folder left out:
// the readme, a folder of commands and a native addon's build are filled in below from the
// archive, and gitHead, AUTHORS and man pages are not sent.
const STEPS = [
  "_attributes",
  "_id",
  "bundledDependencies",
  "bundleDependencies",
  "bundleDependenciesDeleteFalse",
  "overrides",
  "scriptpath",
  "bin",
  "normalizeData",
];

const Loose = Schema.Record(Schema.String, Schema.Unknown);

/** The package.json in the file, as npm publishes one. */
const manifestOf = async (bytes: Uint8Array) => {
  const contents = await readArchive(bytes);
  const raw = Schema.decodeUnknownSync(Loose)(
    JSON.parse(contents.texts.get("package.json") ?? "")
  );
  const { directories } = Schema.decodeUnknownSync(Manifest)(raw);
  const scripts = Schema.is(Text)(raw.scripts) ? raw.scripts : {};
  const builds =
    contents.paths.some((each) => /^[^/]+\.gyp$/u.test(each)) &&
    raw.gypfile !== false &&
    scripts.install === undefined &&
    scripts.preinstall === undefined;
  const filled = {
    ...raw,
    ...(raw.bin === undefined && directories?.bin !== undefined
      ? { bin: binsOf(contents, directories.bin) }
      : undefined),
    ...(builds
      ? {
          gypfile: true,
          scripts: { ...scripts, install: "node-gyp rebuild" },
        }
      : undefined),
    ...(raw.readme === undefined ? readmeOf(contents) : undefined),
  };
  const { content } = await new PackageJson()
    .fromJSON(JSON.stringify(filled))
    .normalize({ steps: STEPS });
  // Whoever installs a package never needs these, and npm takes them out too.
  const { patchedDependencies: _patched, ...published } =
    Schema.decodeUnknownSync(Loose)(content);
  return published;
};

/** Why this package may not go out as the call says, if so. */
const whyNot = (
  release: Release,
  manifest: typeof Manifest.Type
): string | undefined => {
  const { access, ...config } = manifest.publishConfig ?? {};
  // `registry`, or one for the package's scope (`@scope:registry`).
  const elsewhere = Object.entries(config).some(
    ([key, value]) =>
      /(?:^|:)registry$/u.test(key) && !NPM_REGISTRY.test(String(value))
  );
  if (
    manifest.name !== release.package ||
    manifest.version !== release.version
  ) {
    return "the file holds another package or version than the call names.";
  }
  if (manifest.private !== undefined && manifest.private !== false) {
    return "its package.json says private, so its author does not want it published.";
  }
  if (manifest.packageExtensions !== undefined) {
    return "its package.json has packageExtensions, which npm does not publish.";
  }
  if (elsewhere) {
    return "its package.json publishes to another registry than npm's.";
  }
  if (access !== undefined && access !== null && access !== release.access) {
    return "its publishConfig sets another access than the call: pass the same access, so the person approves it.";
  }
  return release.access === "restricted" && !release.package.startsWith("@")
    ? "only a scoped package can be restricted."
    : undefined;
};

/** The document npm's registry takes for one release, its file inside. */
export const documentFor = Effect.fnUntraced(function* documentFor(
  release: Release
) {
  const stored = yield* call(getObject, release.file).pipe(
    Effect.mapError(() =>
      refused(
        "storage could not hand over the file. Check the bucket, the key and the 10 MiB limit."
      )
    )
  );
  const bytes = Buffer.from(stored.body_base64, "base64");
  if (stored.offset !== 0 || bytes.length !== stored.size) {
    return yield* refused("storage handed over only part of the file.");
  }
  const integrity = `sha512-${digest("sha512", bytes).digest("base64")}`;
  if (integrity !== release.integrity) {
    return yield* refused("the file's integrity is not the one in the call.");
  }
  const content = yield* Effect.tryPromise({
    catch: () => refused("the file is not a package that npm pack made."),
    try: async () => await manifestOf(bytes),
  });
  const manifest = yield* Schema.decodeUnknownEffect(Manifest)(content).pipe(
    Effect.mapError(() => refused("its package.json has no name or version."))
  );
  const reason = whyNot(release, manifest);
  if (reason !== undefined) {
    return yield* refused(reason);
  }
  const { name, version } = manifest;
  const file = `${name}-${version}.tgz`;
  return {
    _attachments: {
      [file]: {
        content_type: "application/octet-stream",
        data: stored.body_base64,
        length: bytes.length,
      },
    },
    _id: name,
    access: release.access ?? null,
    description: manifest.description,
    "dist-tags": { [release.tag]: version },
    name,
    versions: {
      [version]: {
        ...content,
        _id: `${name}@${version}`,
        dist: {
          integrity,
          shasum: digest("sha1", bytes).digest("hex"),
          // As npm's own client writes it; the registry serves it over HTTPS.
          tarball: `http://registry.npmjs.org/${name}/-/${file}`,
        },
      },
    },
  };
});
