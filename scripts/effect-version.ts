// One Effect version across the repository. `packages/iii-effect` names it (its `effect`
// dependency); every package pins `effect` and the `@effect/*` packages of that line to it: the
// workspace's (`packages/*`, `workers/*`), each example's (`examples/*`), which installs on its
// own with a lockfile of its own, and each package that installs on its own the same way (a
// `pnpm-workspace.yaml` of its own, as `packages/ui-sdk-effect` has) with its folders' packages. A branch that started on an older Effect runs this after
// rebasing: it rewrites the pins and regenerates every lockfile, which a textual merge of two
// lockfiles leaves broken.
// On such a lockfile `pnpm effect-version` first prints pnpm's own `ERR_PNPM_LOCKFILE_MISSING_DEPENDENCY`
// from the install pnpm runs before any script; the script still runs and repairs it.
//   pnpm effect-version            set every pin to the repository's version, then pnpm install
//   pnpm effect-version --check    list the pins that differ and exit 1, writing nothing
// It uses Node's own modules only, so on a checkout with nothing installed yet it runs as
// `node scripts/effect-version.ts`, and installs what it needs itself.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const FIELDS = ["dependencies", "devDependencies", "peerDependencies"] as const;
export const FIX = "pnpm effect-version";

type Manifest = Partial<
  Record<(typeof FIELDS)[number], Record<string, string>>
>;

/** A pin of `effect`, or of an `@effect/*` package on the same major line, to another version. */
export interface Pin {
  readonly file: string;
  readonly name: string;
  readonly version: string;
}

// Node's own modules only: this runs on a checkout where nothing is installed yet.
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A package.json's dependency fields, keeping only entries whose value is a string. */
export const parseManifest = (text: string): Manifest => {
  const value: unknown = JSON.parse(text);
  const manifest: Manifest = {};
  if (!isRecord(value)) {
    return manifest;
  }
  for (const field of FIELDS) {
    const entries = value[field];
    if (isRecord(entries)) {
      manifest[field] = Object.fromEntries(
        Object.entries(entries).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string"
        )
      );
    }
  }
  return manifest;
};

const isEffect = (name: string) =>
  name === "effect" || name.startsWith("@effect/");

const majorOf = (version: string) =>
  /^\D*(?<major>\d+)\./u.exec(version)?.groups?.major;

/** The version `packages/iii-effect` depends on: the repository's. */
export const repositoryVersion = (at = root): string => {
  const manifest = parseManifest(
    readFileSync(
      path.join(at, "packages", "iii-effect", "package.json"),
      "utf-8"
    )
  );
  const version = manifest.dependencies?.effect;
  if (version === undefined) {
    throw new Error(
      "packages/iii-effect/package.json has no effect dependency"
    );
  }
  return version;
};

/** `<parent>/<folder>/<file>` for every folder of `parent` that has `file`, relative to `at`. */
const inFolders = (at: string, parent: string, file: string) =>
  existsSync(path.join(at, parent))
    ? readdirSync(path.join(at, parent), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(parent, entry.name, file))
        .filter((found) => existsSync(path.join(at, found)))
    : [];

/** Each package of `packages/` that is a workspace of its own, relative to `at`. */
const ownWorkspaces = (at: string) =>
  inFolders(at, "packages", "pnpm-workspace.yaml").map((file) =>
    path.dirname(file)
  );

/** Every package.json of the workspace, of the examples and of the packages that install on their own, relative to `at`. */
export const manifests = (at = root): string[] => [
  "package.json",
  ...["packages", "workers", "examples"].flatMap((parent) =>
    inFolders(at, parent, "package.json")
  ),
  ...ownWorkspaces(at).flatMap((folder) =>
    inFolders(at, folder, "package.json")
  ),
];

/** Every lockfile, relative to `at`: the workspace's, then each example's, then each package's that installs on its own. */
export const lockfiles = (at = root): string[] => [
  "pnpm-lock.yaml",
  ...inFolders(at, "examples", "pnpm-lock.yaml"),
  ...ownWorkspaces(at).map((folder) => path.join(folder, "pnpm-lock.yaml")),
];

/**
 * The pins in `manifest` that differ from `version`. Only `effect` and the `@effect/*` packages
 * on its major line are Effect's version line; `workspace:` and other lines are left alone.
 */
export const pinsIn = (
  file: string,
  manifest: Manifest,
  version: string
): Pin[] =>
  FIELDS.flatMap((field) =>
    Object.entries(manifest[field] ?? {})
      .filter(
        ([name, pinned]) =>
          isEffect(name) &&
          !pinned.startsWith("workspace:") &&
          majorOf(pinned) === majorOf(version) &&
          pinned !== version
      )
      .map(([name, pinned]) => ({ file, name, version: pinned }))
  );

/** Every pin of the workspace at `at` that differs from the repository's version. */
export const strayPins = (at = root): Pin[] => {
  const version = repositoryVersion(at);
  return manifests(at).flatMap((file) =>
    pinsIn(
      file,
      parseManifest(readFileSync(path.join(at, file), "utf-8")),
      version
    )
  );
};

/** A version of an Effect package on the repository's line that the lockfile names elsewhere. */
export interface LockedStray {
  readonly name: string;
  readonly version: string;
  /** The first line that names it, 1-based. */
  readonly line: number;
}

const EFFECT_NAME = String.raw`effect|@effect\/[a-z0-9-]+`;
/** `effect@4.2.0` or `@effect/x@4.2.0` anywhere: a package key, a snapshot key, a peer suffix. */
const REFERENCE = new RegExp(
  String.raw`(?:^|[\s'(])(?<name>${EFFECT_NAME})@(?<version>\d+\.\d+\.\d+[^\s'():]*)`,
  "gu"
);
/** An importer's entry: the dependency's name, then its specifier, then its resolved version. */
const IMPORTED = new RegExp(
  String.raw`^ +'?(?<name>${EFFECT_NAME})'?:\n +specifier: [^\n]*\n +version: (?<version>[^\s(]+)`,
  "gmu"
);

/**
 * Every Effect package version on `version`'s major line that the lockfile names and that is not
 * `version`: in an importer's resolved version, a package or snapshot key, or another package's
 * peer suffix. One entry per name and version.
 */
export const lockfileStrays = (
  lockfile: string,
  version: string
): LockedStray[] => {
  const found = new Map<string, LockedStray>();
  const lineAt = (index: number) => lockfile.slice(0, index).split("\n").length;
  for (const pattern of [IMPORTED, REFERENCE]) {
    for (const match of lockfile.matchAll(pattern)) {
      const { name = "", version: named = "" } = match.groups ?? {};
      const key = `${name}@${named}`;
      if (
        named !== version &&
        majorOf(named) === majorOf(version) &&
        !found.has(key)
      ) {
        found.set(key, { line: lineAt(match.index), name, version: named });
      }
    }
  }
  return [...found.values()].toSorted((a, b) => a.line - b.line);
};

/** Every lockfile's strays as check lines, each naming the fix. */
export const lockfileProblems = (at = root): string[] => {
  const version = repositoryVersion(at);
  return lockfiles(at).flatMap((lockfile) =>
    lockfileStrays(readFileSync(path.join(at, lockfile), "utf-8"), version).map(
      (stray) =>
        `${lockfile}:${stray.line} names ${stray.name}@${stray.version}; the repository is on ${version}. Fix: ${FIX}`
    )
  );
};

/** The same text with the stray pins set to `version`; key order and layout are kept. */
export const repinned = (
  text: string,
  pins: readonly Pin[],
  version: string
): string => {
  let current = text;
  for (const pin of pins) {
    current = current.replace(
      `"${pin.name}": "${pin.version}"`,
      `"${pin.name}": "${version}"`
    );
  }
  return current;
};

if (import.meta.main) {
  const version = repositoryVersion();
  const pins = strayPins();
  if (process.argv.includes("--check")) {
    for (const pin of pins) {
      console.error(
        `${pin.file} pins ${pin.name} ${pin.version}; the repository is on ${version}`
      );
    }
    const locked = lockfileProblems();
    for (const problem of locked) {
      console.error(problem);
    }
    if (pins.length > 0 || locked.length > 0) {
      console.error(`Fix: ${FIX}`);
      process.exit(1);
    }
    console.log(`Every package is on Effect ${version}.`);
  } else {
    for (const file of new Set(pins.map((pin) => pin.file))) {
      const full = path.join(root, file);
      writeFileSync(
        full,
        repinned(
          readFileSync(full, "utf-8"),
          pins.filter((pin) => pin.file === file),
          version
        )
      );
      console.log(`${file}: Effect ${version}`);
    }
    // --fix-lockfile repairs a lockfile a textual merge left without an entry it names; the
    // frozen install after it proves CI will accept the result. Each example installs in its own
    // folder, against its own lockfile.
    for (const lockfile of lockfiles()) {
      const cwd = path.join(root, path.dirname(lockfile));
      execFileSync("pnpm", ["install", "--fix-lockfile"], {
        cwd,
        stdio: "inherit",
      });
      execFileSync("pnpm", ["install", "--frozen-lockfile"], {
        cwd,
        stdio: "inherit",
      });
    }
    console.log(
      `Every package is on Effect ${version}, and every lockfile installs as CI installs it.`
    );
  }
}
