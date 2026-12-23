// The .tgz a release goes out as: read whole from iii's storage worker, held against what the
// person approved, and turned into the document npm's registry takes. npm's own library reads
// its package.json, so npm gets the manifest `npm publish <file>` would send.
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import PackageJson from "@npmcli/package-json";
import { Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import { extract } from "tar";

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

/** The most a package may unpack to: far above any real one, far below filling the disk. */
const MOST_UNPACKED = 200 * 1024 * 1024;

/** The parts of a package.json that decide whether, where and as what it may be published. */
const Manifest = Schema.Struct({
  description: Schema.optionalKey(Schema.String),
  name: Schema.String,
  packageExtensions: Schema.optionalKey(Schema.Unknown),
  private: Schema.optionalKey(Schema.Unknown),
  publishConfig: Schema.optionalKey(
    Schema.Struct({
      access: Schema.optionalKey(Schema.NullOr(Schema.String)),
      registry: Schema.optionalKey(Schema.String),
    })
  ),
  version: Schema.String,
});

const refused = (reason: string) => new PackageRefused({ reason });

const NPM_REGISTRY = /^https:\/\/registry\.npmjs\.org\/?$/u;

const digest = (algorithm: "sha1" | "sha512", bytes: Uint8Array) =>
  createHash(algorithm).update(bytes);

/** Unpack the file into a folder of its own and read its package.json as npm does. */
const manifestOf = (bytes: Uint8Array) =>
  Effect.acquireUseRelease(
    Effect.promise(
      async () => await mkdtemp(path.join(tmpdir(), "npm-release-"))
    ),
    (folder) =>
      Effect.tryPromise({
        catch: () => refused("the file is not a package that npm pack made."),
        try: async () => {
          const file = path.join(folder, "package.tgz");
          const unpacked = path.join(folder, "package");
          await writeFile(file, bytes);
          let size = 0;
          await extract({
            cwd: folder,
            file,
            filter: (_, entry) => {
              size += entry.size ?? 0;
              if (size > MOST_UNPACKED) {
                throw new Error("too large unpacked");
              }
              return true;
            },
            strict: true,
          });
          const { content } = await PackageJson.prepare(unpacked);
          return content;
        },
      }),
    (folder) =>
      Effect.promise(async () => {
        await rm(folder, { force: true, recursive: true });
      })
  );

/** Why this package may not go out as the call says, if so. */
const whyNot = (
  release: Release,
  manifest: typeof Manifest.Type
): string | undefined => {
  const { access, registry } = manifest.publishConfig ?? {};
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
  if (registry !== undefined && !NPM_REGISTRY.test(registry)) {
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
  const content = yield* manifestOf(bytes);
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
