// Which of Effect's packages the workspace installs, at which version, with which modules: read
// from the root lockfile and the package files under node_modules/.pnpm, never by running them.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export interface Installed {
  readonly version: string;
  /** The package's own folder, where `src/` and `dist/` are. */
  readonly folder: string;
  readonly modules: readonly string[];
}

/**
 * `effect` itself and every `@effect/*` package, but `@effect/tsgo`: the type checker that reports
 * Effect's diagnostics, a tool on its own version line with no modules to import, whose binaries
 * come one package per platform and install only on their own.
 */
export const isEffectPackage = (name: string) =>
  (name === "effect" || name.startsWith("@effect/")) &&
  !/^@effect\/tsgo(?:-|$)/u.test(name);

/**
 * The modules a package's files declare: every `dist/**\/*.d.ts` outside an `internal/` folder
 * and other than an `index.d.ts`, named as imported (`effect/http/HttpClient`). Paths are relative
 * to the package (`dist/Effect.d.ts`), as a folder or a tarball's `package/` holds them.
 */
export const modulesOf = (name: string, files: readonly string[]): string[] =>
  files
    .map((file) => file.replaceAll("\\", "/"))
    .filter(
      (file) =>
        file.startsWith("dist/") &&
        file.endsWith(".d.ts") &&
        !file.split("/").includes("internal") &&
        path.posix.basename(file) !== "index.d.ts"
    )
    .map((file) => `${name}/${file.slice("dist/".length, -".d.ts".length)}`)
    .toSorted();

const LOCKED =
  /^ {2}'?(?<name>effect|@effect\/[^@'\s]+)@(?<version>[^('\s:]+)'?:$/gmu;

/** Effect's packages the lockfile resolves, each with every version it names. */
export const lockedVersions = (lockfile: string): Map<string, Set<string>> => {
  const found = new Map<string, Set<string>>();
  for (const match of lockfile.matchAll(LOCKED)) {
    const { name = "", version = "" } = match.groups ?? {};
    if (isEffectPackage(name)) {
      found.set(name, (found.get(name) ?? new Set()).add(version));
    }
  }
  return found;
};

const filesUnder = (folder: string): string[] =>
  existsSync(folder)
    ? readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) =>
          path.relative(folder, path.join(entry.parentPath, entry.name))
        )
    : [];

export interface Found {
  readonly installed: ReadonlyMap<string, Installed>;
  /** What stopped a package from being read; each line says its fix. */
  readonly problems: readonly string[];
}

/** Effect's packages as the workspace at `root` installs them. */
export const installedPackages = (root: string): Found => {
  const installed = new Map<string, Installed>();
  const problems: string[] = [];
  const store = path.join(root, "node_modules", ".pnpm");
  const entries = existsSync(store) ? readdirSync(store) : [];
  const locked = lockedVersions(
    readFileSync(path.join(root, "pnpm-lock.yaml"), "utf-8")
  );
  for (const [name, versions] of locked) {
    if (versions.size > 1) {
      problems.push(
        `pnpm-lock.yaml resolves ${name} at ${[...versions].join(" and ")}. Fix: pnpm effect-version`
      );
      continue;
    }
    const [version = ""] = versions;
    const stem = `${name.replace("/", "+")}@${version}`;
    const entry = entries.find(
      (each) => each === stem || each.startsWith(`${stem}_`)
    );
    if (entry === undefined) {
      problems.push(
        `pnpm-lock.yaml resolves ${name}@${version} and node_modules/.pnpm does not have it. Fix: run pnpm install`
      );
      continue;
    }
    const folder = path.join(store, entry, "node_modules", name);
    installed.set(name, {
      folder,
      modules: modulesOf(
        name,
        filesUnder(path.join(folder, "dist")).map((file) => `dist/${file}`)
      ),
      version,
    });
  }
  return { installed, problems };
};
