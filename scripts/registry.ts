// What the iii registry holds of a worker, and whether this repository may publish it.
// A version there is immutable: the same bytes again is a no-op, different bytes are refused.
// pack-worker packs the same code to the same bytes, so comparing the bundle's SHA-256 with the
// published one says whether the code changed since that version went out.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { root } from "./scaffold.ts";

/** The registry's public API; `/download/<name>?version=` answers 404 for a version it lacks. */
export const REGISTRY_API = "https://api.workers.iii.dev";

/** A member of a parsed JSON value, or undefined. */
export const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Object.entries(value).find(([entry]) => entry === key)?.[1]
    : undefined;

/**
 * The engine version the registry is asked on behalf of: it refuses to describe a version whose
 * `iii_engine_version` excludes the asking engine. iii-sdk shares its version with the engine.
 */
const engineVersion = (): string => {
  const pinned = field(
    field(
      JSON.parse(readFileSync(path.join(root, "package.json"), "utf-8")),
      "devDependencies"
    ),
    "iii-sdk"
  );
  return typeof pinned === "string" ? pinned : "";
};

/** A worker folder as publishing sees it. */
export interface Worker {
  readonly folder: string;
  readonly dir: string;
  readonly name: string;
  readonly version: string;
  /** `"iii": { "publish": true }` in its package.json: only then may it go onto the registry. */
  readonly publish: boolean;
  /** The packages it depends on from this workspace (`workspace:*`). */
  readonly uses: readonly string[];
}

/** Whether a package.json opts its worker into the registry. Off unless it says so. */
export const optsIn = (packageJson: unknown): boolean =>
  field(field(packageJson, "iii"), "publish") === true;

/** Every folder in workers/, in name order. */
export const workerFolders = (): string[] =>
  readdirSync(path.join(root, "workers"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted();

export const readWorker = (folder: string): Worker => {
  const dir = path.join(root, "workers", folder);
  const manifest: unknown = JSON.parse(
    readFileSync(path.join(dir, "package.json"), "utf-8")
  );
  const name = field(manifest, "name");
  const version = field(manifest, "version");
  if (typeof name !== "string" || typeof version !== "string") {
    throw new TypeError(
      `workers/${folder}/package.json needs a name and a version`
    );
  }
  const dependencies = field(manifest, "dependencies");
  const uses = Object.entries(
    typeof dependencies === "object" && dependencies !== null
      ? dependencies
      : {}
  ).flatMap(([dependency, range]) =>
    String(range).startsWith("workspace:") ? [dependency] : []
  );
  return { dir, folder, name, publish: optsIn(manifest), uses, version };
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
  url.searchParams.set("iii_version", engineVersion());
  const response = await fetchOnce(url, {
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 404) {
    return undefined;
  }
  const body: unknown = await response.json().catch(() => null);
  // The version is there but declares another engine line: only a new version can fix that.
  if (response.status === 409) {
    return INCOMPATIBLE;
  }
  const digest = field(body, "sha256");
  if (!response.ok || typeof digest !== "string") {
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

/** The line a pull request fails with when a published version's code changed. */
export const bumpMessage = (worker: Worker): string =>
  `${worker.name} ${worker.version} is on the registry with other bytes: bump the version in workers/${worker.folder}/package.json`;
