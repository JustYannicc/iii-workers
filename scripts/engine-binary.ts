// The iii binary `pnpm engine` runs: the one III_BIN names when it is set, else the pinned
// version's release from iii's GitHub releases, downloaded once into the user's cache folder and
// checked against the SHA-256 sums committed in iii-release.json. Never an `iii` found on PATH,
// and never a binary whose sum is not committed here.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { Option, Schema } from "effect";

import { isRecord, text } from "./worker-shape.ts";

const Sha256 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

const ReleasesSchema = Schema.Record(
  Schema.String,
  Schema.Struct({
    platforms: Schema.Record(
      Schema.String,
      Schema.Struct({
        /** The release asset, a .tar.gz holding one file, `iii`. */
        asset: Schema.String,
        /** The `iii` inside it, checked again on every reuse of the cached copy. */
        binarySha256: Sha256,
        sha256: Sha256,
      })
    ),
    tag: Schema.String,
  })
);
export type Releases = typeof ReleasesSchema.Type;

const rootPackage: unknown = JSON.parse(
  readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf-8")
);
/** The iii the repository pins: the exact iii-sdk version, whose release is the engine's too. */
export const PINNED_III = text(
  isRecord(rootPackage) && isRecord(rootPackage.devDependencies)
    ? rootPackage.devDependencies["iii-sdk"]
    : undefined
);

export const RELEASES_FILE = path.join(import.meta.dirname, "iii-release.json");

export const readReleases = (file: string = RELEASES_FILE): Releases =>
  Option.getOrElse(
    Schema.decodeUnknownOption(Schema.fromJsonString(ReleasesSchema))(
      readFileSync(file, "utf-8")
    ),
    () => {
      throw new Error(
        `${path.basename(file)} is not a table of iii releases and their SHA-256 sums.`
      );
    }
  );

/** Where the binary comes from, and the environment that decides it. */
export interface Machine {
  readonly env: Readonly<Partial<Record<string, string>>>;
  readonly platform: string;
  readonly arch: string;
  readonly home: string;
}

/** What touches the network and the archive; tests give their own. */
export interface Fetcher {
  /** Writes the bytes at `url` into the new file `file`. */
  readonly download: (url: string, file: string) => Promise<void>;
  /** Extracts the member `iii` of the archive `archive` into the directory `into`. */
  readonly extract: (archive: string, into: string) => void;
}

export interface IiiSource {
  readonly bin: string;
  readonly from: "III_BIN" | "cache" | "download";
}

export const systemFetcher: Fetcher = {
  download: async (url, file) => {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Downloading ${url} answered ${response.status}.`);
    }
    writeFileSync(file, new Uint8Array(await response.arrayBuffer()), {
      flag: "wx",
    });
  },
  extract: (archive, into) => {
    execFileSync("tar", ["-xzf", archive, "-C", into, "iii"], {
      stdio: ["ignore", "ignore", "pipe"],
    });
  },
};

/** The user's cache folder for iii `version`: macOS's Library/Caches in the home folder, else XDG's. */
export const cacheDir = (machine: Machine, version: string): string => {
  const xdg = machine.env.XDG_CACHE_HOME;
  let base = path.join(machine.home, ".cache");
  if (machine.platform === "darwin") {
    base = path.join(machine.home, "Library", "Caches");
  } else if (xdg !== undefined && path.isAbsolute(xdg)) {
    base = xdg;
  }
  return path.join(base, "iii-workers", "iii", version);
};

const sha256Of = (file: string): string | undefined => {
  try {
    return createHash("sha256").update(readFileSync(file)).digest("hex");
  } catch {
    return undefined;
  }
};

/**
 * The iii binary to run for the pinned `version`. III_BIN wins when set. Otherwise the cached
 * copy, when its sum is the committed one; else the release asset is downloaded, checked,
 * unpacked, checked again and moved into the cache. Any mismatch deletes what was fetched and
 * throws; so does a platform with no committed sum.
 */
export const resolveIii = async (
  version: string,
  releases: Releases,
  machine: Machine,
  fetcher: Fetcher = systemFetcher
): Promise<IiiSource> => {
  const named = machine.env.III_BIN;
  if (named !== undefined && named !== "") {
    // The scratch-engine check knows the engine by a binary called iii (isEngineCommand).
    if (path.basename(named) !== "iii") {
      throw new Error(
        `III_BIN names ${path.basename(named)}; it must name a file called iii, or the scratch-engine check will not know its engine. Link or rename it.`
      );
    }
    return { bin: named, from: "III_BIN" };
  }
  const platform = `${machine.platform}-${machine.arch}`;
  const release = releases[version];
  const entry = release?.platforms[platform];
  if (release === undefined || entry === undefined) {
    throw new Error(
      `scripts/iii-release.json has no SHA-256 for iii ${version || "(no iii-sdk pin)"} on ${platform}, so \`pnpm engine\` will not download it. Set III_BIN to the path of an iii ${version} binary you trust.`
    );
  }
  const dir = cacheDir(machine, version);
  const bin = path.join(dir, "iii");
  if (sha256Of(bin) === entry.binarySha256) {
    return { bin, from: "cache" };
  }
  // Missing, or changed since it was checked: fetched again, never run as it is.
  rmSync(bin, { force: true });
  mkdirSync(dir, { recursive: true });
  // Its own folder per run: two worktrees downloading at once never share a file.
  const work = mkdtempSync(path.join(dir, ".download-"));
  try {
    const archive = path.join(work, entry.asset);
    const url = `https://github.com/iii-hq/iii/releases/download/${release.tag}/${entry.asset}`;
    await fetcher.download(url, archive);
    const got = sha256Of(archive);
    if (got !== entry.sha256) {
      throw new Error(
        `The downloaded ${entry.asset} (iii ${version}) has SHA-256 ${got ?? "(unreadable)"}, not the ${entry.sha256} committed in scripts/iii-release.json. It was deleted and nothing ran. Try again; if it persists, set III_BIN to an iii ${version} binary you trust.`
      );
    }
    const unpacked = path.join(work, "out");
    mkdirSync(unpacked);
    fetcher.extract(archive, unpacked);
    const extracted = path.join(unpacked, "iii");
    if (sha256Of(extracted) !== entry.binarySha256) {
      throw new Error(
        `The iii inside ${entry.asset} is not the one whose SHA-256 is committed in scripts/iii-release.json. It was deleted and nothing ran.`
      );
    }
    chmodSync(extracted, 0o755);
    renameSync(extracted, bin);
  } finally {
    rmSync(work, { force: true, recursive: true });
  }
  return { bin, from: "download" };
};
