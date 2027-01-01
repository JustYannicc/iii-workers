// The .tgz a release goes out as: read whole from iii's storage worker, held against what the
// person approved, and turned into the document npm's registry takes. The archive is read in
// memory and never unpacked, so nothing in it can name a file of this machine: npm's own
// package.json reader follows a .git/HEAD it finds on disk, wherever that points.
import { createHash } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";

import PackageJson from "@npmcli/package-json";
import { Effect, Option, Schema } from "effect";
import type { Types } from "effect";
import { call } from "iii-effect";
import { getObject } from "iii-effect-adapters/storage";
import { Parser } from "tar/core";
import type { EntryData } from "tar/core";

import { PackageRefused } from "./contracts.ts";
import type { publishPackage } from "./contracts.ts";

type Release = typeof publishPackage.input.Type;

// iii's storage worker, as far as this worker uses it
// (https://github.com/iii-hq/workers/tree/main/storage). One call returns at most 10 MiB.
// What one approved file may cost this worker. npm's reader works through a package.json at length
// (a licence expression above all), so its size bounds the time, and the unpacked size the memory.
const MOST_UNPACKED = 100 * 1024 * 1024;
const MOST_ENTRIES = 50_000;
const MOST_MANIFEST = 256 * 1024;
const MOST_README = 1024 * 1024;

/** The parts of a package.json that decide whether, where and as what it may be published. */
const Manifest = Schema.Struct({
  description: Schema.optionalKey(Schema.String),
  name: Schema.String,
  packageExtensions: Schema.optionalKey(Schema.Unknown),
  private: Schema.optionalKey(Schema.Unknown),
  publishConfig: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Unknown)
  ),
  version: Schema.String,
});

const NPM_REGISTRY = /^https:\/\/registry\.npmjs\.org\/?$/u;

const digest = (algorithm: "sha1" | "sha512", bytes: Uint8Array) =>
  createHash(algorithm).update(bytes);

const refused = (reason: string) => new PackageRefused({ reason });

const unzip = promisify(gunzip);

/** A package's files as npm packs them: their paths in the package, and the text of a few. */
interface Contents {
  readonly paths: readonly string[];
  readonly texts: ReadonlyMap<string, string>;
}

const README = /^readme(?:\.[^/]*)?$/iu;
const MARKDOWN = /\.m?a?r?k?d?o?w?n?$/iu;

const NOT_PACKED =
  "the archive is not one that npm pack made: it holds links, odd paths, a second package.json or data after its end.";

/** An entry's path in the package: npm takes the first folder off, whatever its name. */
const pathOf = ({ path: named, type }: EntryData): string => {
  const isFolder = type === "Directory";
  const parts = (isFolder ? named.replace(/\/$/u, "") : named).split("/");
  const isFile = type === "File" || type === "OldFile";
  if (
    !(isFile || isFolder) ||
    parts.some((part) => part === "" || part === "." || part === "..") ||
    (isFile && parts.length < 2)
  ) {
    throw refused(NOT_PACKED);
  }
  return isFile ? parts.slice(1).join("/") : "";
};

/** How much of a file is read: of the two that become the manifest, all or a refusal. */
const mostOf = (at: string): number => {
  if (at === "package.json") {
    return MOST_MANIFEST;
  }
  return README.test(at) ? MOST_README : 0;
};

const unpacked = async (bytes: Uint8Array): Promise<Uint8Array> => {
  try {
    return await unzip(bytes, { maxOutputLength: MOST_UNPACKED });
  } catch {
    throw refused("the file is not a .tgz, or unpacks to more than 100 MiB.");
  }
};

/**
 * Read the archive in memory. Anything npm's own reader could take differently from this one is
 * refused, so the package.json checked here is the one people install: other kinds of entries,
 * paths that need tidying, a second package.json whatever its letters, bytes after the end.
 */
const readArchive = async (bytes: Uint8Array): Promise<Contents> => {
  const archive = await unpacked(bytes);
  const parser = new Parser({ strict: true });
  parser.push(archive);
  parser.end();
  const paths: string[] = [];
  const texts = new Map<string, string>();
  let entries = 0;
  let manifests = 0;
  let at = "";
  let parts: Uint8Array[] = [];
  for (
    let event = parser.next();
    event !== undefined && event.type !== "end";
    event = parser.next()
  ) {
    if (event.type === "entry") {
      at = pathOf(event.entry);
      parts = [];
      entries += 1;
      manifests += at.toLowerCase() === "package.json" ? 1 : 0;
      if (entries > MOST_ENTRIES || manifests > 1) {
        throw refused(
          manifests > 1 ? NOT_PACKED : "it holds more than 50,000 files."
        );
      }
      if (mostOf(at) > 0 && event.entry.size > mostOf(at)) {
        throw refused(
          at === "package.json"
            ? "its package.json is larger than 256 KiB."
            : "its readme is larger than 1 MiB."
        );
      }
      if (at !== "") {
        paths.push(at);
      }
    } else if (mostOf(at) > 0) {
      if (event.type === "body") {
        parts.push(event.data);
      } else {
        texts.set(at, Buffer.concat(parts).toString("utf-8"));
      }
    }
  }
  if (archive.subarray(parser.position).some((byte) => byte !== 0)) {
    throw refused(NOT_PACKED);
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

/** The commands of a package that names a folder of them (`directories.bin`), hidden files aside. */
const binsOf = ({ paths }: Contents, named: string) => {
  const folder = path.posix.join("/", named).replaceAll(/^\/+|\/+$/gu, "");
  if (folder === "") {
    throw refused("its directories.bin names the whole package.");
  }
  const inside = paths
    .filter((each) => each.startsWith(`${folder}/`))
    .map((each) => each.slice(folder.length + 1))
    .filter((each) => !each.split("/").some((part) => part.startsWith(".")));
  return Object.fromEntries(
    inside.map((each) => [path.posix.basename(each), `${folder}/${each}`])
  );
};

/** The types beside a package's main file, which npm names in the manifest when it does not. */
const typesOf = ({ paths }: Contents, main: string) => {
  const { dir, name } = path.posix.parse(path.posix.join("/", main));
  const types = path.posix.join(dir, `${name}.d.ts`).slice(1);
  return paths.includes(types) ? `./${types}` : undefined;
};

// npm's own steps for a manifest it publishes, those that read the package's folder left out:
// the readme, a folder of commands, the types beside the main file and a native addon's build are
// filled in below from the archive, and gitHead, AUTHORS and man pages are not sent.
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

const parsed = (text: string | undefined) => {
  if (text === undefined) {
    throw refused("it has no package.json.");
  }
  // npm reads one that starts with a byte order mark too.
  const read = Schema.decodeUnknownOption(Schema.fromJsonString(Loose))(
    text.replace(/^\uFEFF/u, "")
  );
  if (Option.isNone(read)) {
    throw refused("its package.json is not a JSON object.");
  }
  return read.value;
};

const isText = Schema.is(Schema.String);
const isSaid = Schema.is(Schema.NonEmptyString);

/** The package.json in the file, as npm publishes one. */
const manifestOf = async (bytes: Uint8Array) => {
  const contents = await readArchive(bytes);
  const raw = parsed(contents.texts.get("package.json"));
  const filled: Types.Mutable<typeof Loose.Type> = { ...raw };
  const { bin } = Schema.is(Loose)(raw.directories) ? raw.directories : {};
  if (raw.bin === undefined && isText(bin)) {
    filled.bin = binsOf(contents, bin);
  }
  const scripts = Schema.is(Loose)(raw.scripts) ? raw.scripts : {};
  if (
    contents.paths.some((each) => /^[^/]+\.gyp$/u.test(each)) &&
    raw.gypfile !== false &&
    !isSaid(scripts.install) &&
    !isSaid(scripts.preinstall)
  ) {
    filled.gypfile = true;
    filled.scripts = { ...scripts, install: "node-gyp rebuild" };
  }
  if (!("types" in raw || "typings" in raw)) {
    const types = typesOf(contents, isSaid(raw.main) ? raw.main : "index.js");
    if (types !== undefined) {
      filled.types = types;
    }
  }
  if (!isSaid(raw.readme)) {
    Object.assign(filled, readmeOf(contents));
  }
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
  if (
    access !== undefined &&
    access !== null &&
    // npm reads private as another word for restricted.
    (access === "private" ? "restricted" : access) !== release.access
  ) {
    return "its publishConfig sets another access than the call: pass the same access, so the person approves it.";
  }
  return release.access === "restricted" && !release.package.startsWith("@")
    ? "only a scoped package can be restricted."
    : undefined;
};

/** The one bucket package files are read from: NPM_BUCKET in the environment, else `files`. */
const packageBucket = () => {
  const named = process.env.NPM_BUCKET;
  return named === undefined || named === "" ? "files" : named;
};

/** The document npm's registry takes for one release, its file inside. */
export const documentFor = Effect.fnUntraced(function* documentFor(
  release: Release
) {
  // Before storage is asked anything: what another bucket holds is not said.
  if (release.file.bucket !== packageBucket()) {
    return yield* refused(
      "package files are read from one bucket only, which whoever runs the engine names in NPM_BUCKET (files unless set)."
    );
  }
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
    catch: (failure) =>
      failure instanceof PackageRefused
        ? failure
        : refused("npm's own reader does not take its package.json."),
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
    "dist-tags": { [release.tag]: version },
    name,
    ...(manifest.description === undefined
      ? undefined
      : { description: manifest.description }),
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
