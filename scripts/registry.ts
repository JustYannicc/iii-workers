// What the iii registry holds of a worker, and whether this repository may publish it.
// A version there is immutable: the same bytes again is a no-op, different bytes are refused.
// pack-worker packs the same code to the same bytes, so comparing the bundle's SHA-256 with the
// published one says whether the code changed since that version went out.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { Option, Schema } from "effect";

import { PINNED_III } from "./engine-binary.ts";
import { asksToPublish, optOf } from "./publish-proof.ts";
import type { Opt } from "./publish-proof.ts";
import { namedContracts } from "./worker-contracts.ts";

const root = path.resolve(import.meta.dirname, "..");

/** The registry's public API; `/download/<name>?version=` answers 404 for a version it lacks. */
export const REGISTRY_API = "https://api.workers.iii.dev";

/** A worker folder as publishing sees it. */
export interface Worker {
  readonly folder: string;
  readonly dir: string;
  readonly name: string;
  readonly version: string;
  /** Its contracts' function ids, loaded only when it asks to be published. */
  readonly ids: readonly string[];
  /** Whether it may be published: a recorded proof, or why not. */
  readonly opt: Opt;
}

/** Every folder in workers/ with a package.json, in name order. */
export const workerFolders = (): string[] =>
  readdirSync(path.join(root, "workers"), { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        existsSync(path.join(root, "workers", entry.name, "package.json"))
    )
    .map((entry) => entry.name)
    .toSorted();

const decodeIdentity = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.NonEmptyString,
      version: Schema.NonEmptyString,
    })
  )
);
const decodeDigest = Schema.decodeUnknownOption(
  Schema.Struct({ sha256: Schema.String })
);

export const readWorker = async (folder: string): Promise<Worker> => {
  const dir = path.join(root, "workers", folder);
  const packageJson = readFileSync(path.join(dir, "package.json"), "utf-8");
  const identity = Option.getOrUndefined(decodeIdentity(packageJson));
  if (identity === undefined) {
    throw new TypeError(
      `workers/${folder}/package.json needs a name and a version`
    );
  }
  // Only a worker that asks to be published has its contracts loaded: that is slow.
  const contracts = asksToPublish(packageJson) ? await namedContracts(dir) : [];
  const ids = contracts.map(({ spec }) => spec.id);
  return {
    dir,
    folder,
    ids,
    name: identity.name,
    opt: optOf(packageJson, identity.name, ids),
    version: identity.version,
  };
};

/** The bundle, with every check pack-worker makes; its path. */
export const pack = (folder: string): string =>
  execFileSync(
    process.execPath,
    [path.join(root, "scripts/pack-worker.ts"), folder],
    { encoding: "utf-8", stdio: ["ignore", "pipe", "inherit"] }
  ).trim();

export const sha256 = (file: string): string =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

/** What `publishedSha256` answers for a version published for another engine line. */
export const INCOMPATIBLE = "published for another engine version";

/** The SHA-256 of a published version's bundle, or undefined when the registry lacks it. */
export const publishedSha256 = async (
  name: string,
  version: string,
  fetchOnce: typeof fetch = fetch
): Promise<string | undefined> => {
  const url = new URL(`/download/${encodeURIComponent(name)}`, REGISTRY_API);
  url.searchParams.set("version", version);
  // The registry describes a version only to an engine its iii_engine_version admits.
  url.searchParams.set("iii_version", PINNED_III);
  const response = await fetchOnce(url, {
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 404 || response.status === 409) {
    await response.body?.cancel();
    // 409: there, for another engine line, which only a new version can fix.
    return response.status === 404 ? undefined : INCOMPATIBLE;
  }
  const body: unknown = await response.json().catch(() => null);
  const digest = Option.getOrUndefined(decodeDigest(body))?.sha256;
  if (!response.ok || digest === undefined) {
    throw new Error(
      `the registry answered ${response.status} for ${name} ${version}: ${JSON.stringify(body)}`
    );
  }
  return digest;
};

/** How a bundle stands to the registry: not there yet, there with these bytes, or there with others. */
export type Standing = "new" | "published" | "bump";

export const standing = (
  local: string,
  published: string | undefined
): Standing => {
  if (published === undefined) {
    return "new";
  }
  return published === local ? "published" : "bump";
};

/** The line a pull request fails with when a published version cannot take these bytes. */
export const bumpMessage = (
  worker: Worker,
  published: string | undefined
): string =>
  `${worker.name} ${worker.version} is on the registry ${published === INCOMPATIBLE ? "for another engine line" : "with other bytes"}: bump the version in workers/${worker.folder}/package.json`;

// Never silently turn a tagged release into an untagged one.
export const publishArgs = ([folder, ...flags]: readonly string[]) => {
  if (
    folder === undefined ||
    folder.trim() === "" ||
    folder.startsWith("-") ||
    flags.some((flag) => flag !== "--publish" && flag !== "--start")
  ) {
    return null;
  }
  return {
    folder,
    real: flags.includes("--publish"),
    start: flags.includes("--start"),
  };
};
