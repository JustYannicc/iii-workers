// The code `check:public` and `lint:counts` run, and whether a change touches it. A pull request that
// does is read by somebody who did not write it and merged by hand (AGENTS.md). `pnpm land`
// (land.ts), the lander (lander-rebase.ts) and CI's by-hand job (`lint:counts --by-hand`) ask here.
//
// The files are found by following the imports of the two scripts, so a new one is covered without
// a list to add it to. Both sides count: what the base's checks run, and what the change's would.
// Everything is read from git's objects. Where a side's imports cannot be followed to the end, the
// answer says so (`unread`), and the pull request is merged by hand too. The settings that decide
// what the two load and run are in checks-settings.ts.
//
// The rest of what they read has a rule of its own: scripts/pinned-files.json (land-decision.ts),
// oxlint.config.ts and the lint packages (lint-since.ts), and lint-counts.json, whose counts only fall.
import { isBuiltin } from "node:module";
import path from "node:path";

import type { Schema } from "effect";

import {
  isWorkspace,
  refusePathSettings,
  settingsChanged,
  settingsOf,
} from "./checks-settings.ts";
import {
  foldersAbove,
  jsonAt,
  MANIFEST,
  manifestsAbove,
  isFile,
  objectOf,
  stateOf,
  textOf,
  textsOf,
  treeAt,
  UnreadError,
} from "./checks-tree.ts";
import type { JsonObject, Tree } from "./checks-tree.ts";
import { commitOf, git } from "./git-objects.ts";
import { importsOf, UnparsedError } from "./source-tree.ts";

const COMMANDS = ["check:public", "lint:counts"];
const SCRIPTS = ["scripts/check-public.ts", "scripts/lint-counts.ts"];
/** How CI starts the lint counts (heavy-slot.ts, then scope.ts with affected.ts): compared as they are written. */
const STARTED_BY: ReadonlySet<string> = new Set(
  ["check", "check:run"].flatMap((name) => [name, `pre${name}`, `post${name}`])
);
/** Covered, their imports not followed: what lands a change or starts the checks, check:public's list. */
const ALONE = [
  ".public-deny",
  "scripts/affected.ts",
  "scripts/heavy-slot.ts",
  "scripts/land-decision.ts",
  "scripts/land.ts",
  "scripts/lander-decision.ts",
  "scripts/lander-io.ts",
  "scripts/lander-query.ts",
  "scripts/lander-queue.ts",
  "scripts/lander-rebase.ts",
  "scripts/lander-runs.ts",
  "scripts/lander-stack.ts",
  "scripts/lander.ts",
  "scripts/scope.ts",
];
/** Imports oxlint.config.ts and the plugins that names, by a path it works out as it runs. */
const LOADS_CONFIG = "scripts/oxlint-directives.ts";

const CODE = /\.[cm]?[jt]sx?$/u;
const PACKAGE = /^(?:packages|workers)\/[^/]+\/package\.json$/u;
const INSTALLED = /^(?:(?<folder>.+?)\/)??node_modules(?:\/|$)/u;

/** What a side's checks run and load. */
interface Covered {
  /** Files by path, those that would count once they are there among them. */
  readonly files: Set<string>;
  /** Scripts of the root's package.json. */
  readonly commands: Set<string>;
  /** The packages the files import, by name. */
  readonly packages: Set<string>;
  /** Why there may be more. */
  unread: string | undefined;
}

/** Every path an `exports` entry names, whatever its conditions. */
const pathsIn = (value: Schema.Json | undefined): string[] => {
  const file = textOf(value);
  return file === "" ? Object.values(objectOf(value)).flatMap(pathsIn) : [file];
};

interface Own {
  readonly file: string;
  readonly manifest: JsonObject;
}

/** The packages of the repository, by name; one whose package.json cannot be read has none. */
const packagesOf = (tree: Tree): ReadonlyMap<string, Own> => {
  const manifests = [...tree.files.keys()].filter(
    (file) => PACKAGE.test(file) && isFile(tree, file)
  );
  // All at once: jsonAt finds them read.
  textsOf(tree, manifests);
  return new Map(
    manifests.flatMap((file) => {
      try {
        const manifest = jsonAt(tree, file);
        return [[textOf(manifest.name), { file, manifest }] as const];
      } catch {
        return [];
      }
    })
  );
};

/** The files `specifier`, imported by `from`, loads from the repository's own packages, if any. */
const packageFiles = (
  tree: Tree,
  specifier: string,
  from: string,
  covered: Covered,
  packages: () => ReadonlyMap<string, Own>
): string[] => {
  const name = /^(?:@[^/]+\/)?[^/@#.:][^/:]*(?=\/|$)/u.exec(specifier)?.[0];
  if (name === undefined) {
    throw new UnreadError(`${from} imports what cannot be followed`);
  }
  covered.packages.add(name);
  const above = manifestsAbove(from).map((file) => ({
    file,
    manifest: jsonAt(tree, file),
  }));
  const workspace = above.some(({ file, manifest }) =>
    isWorkspace(manifest, file, name)
  );
  const own =
    above.find(({ manifest }) => manifest.name === name) ??
    packages().get(name);
  if (own === undefined) {
    if (workspace) {
      throw new UnreadError(`${from} imports a package that is not found`);
    }
    return [];
  }
  const entry = `.${specifier.slice(name.length)}`;
  const exported = objectOf(own.manifest.exports);
  const found = Object.hasOwn(exported, entry) ? pathsIn(exported[entry]) : [];
  if (found.length === 0) {
    throw new UnreadError(`${own.file} does not export what ${from} imports`);
  }
  const folder = path.posix.dirname(own.file);
  return [own.file, ...found.map((file) => path.posix.join(folder, file))];
};

/** The two commands, those they run in turn, and each one's `pre` and `post`; the files they name. */
const followCommands = (tree: Tree, covered: Covered): string[] => {
  const scripts = objectOf(jsonAt(tree, MANIFEST).scripts);
  const words = (name: string) =>
    textOf(scripts[name]).split(/[\s"'`;&|()=]+/u);
  // A set visits what is added to it while it is walked.
  for (const name of covered.commands) {
    for (const next of [`pre${name}`, `post${name}`, ...words(name)]) {
      if (Object.hasOwn(scripts, next)) {
        covered.commands.add(next);
      }
    }
  }
  return [...covered.commands].flatMap(words).flatMap((word) => {
    const file = path.posix.normalize(word);
    return CODE.test(file) && tree.files.has(file) ? [file] : [];
  });
};

const followImports = (
  tree: Tree,
  starts: readonly string[],
  covered: Covered
) => {
  let all: ReadonlyMap<string, Own> | undefined;
  const packages = () => (all ??= packagesOf(tree));
  const loaded = (file: string, text: string): string[] =>
    importsOf(text, file).flatMap((each) => {
      if (each.dynamic) {
        if (file === LOADS_CONFIG) {
          return [];
        }
        throw new UnreadError(
          `${file}:${each.line} imports a path only known as it runs`
        );
      }
      const { specifier } = each;
      if (isBuiltin(specifier)) {
        return [];
      }
      if (!/^\.\.?\//u.test(specifier)) {
        return packageFiles(tree, specifier, file, covered, packages);
      }
      const at = path.posix.join(path.posix.dirname(file), specifier);
      if (!tree.files.has(at)) {
        throw new UnreadError(`${file} imports a file that is not there`);
      }
      return [at];
    });
  let next = [...new Set(starts)];
  while (next.length > 0) {
    for (const file of next) {
      covered.files.add(file);
    }
    const code = next.filter((file) => CODE.test(file));
    const found = [...textsOf(tree, code)].flatMap(([file, text]) =>
      loaded(file, text)
    );
    next = [...new Set(found)].filter((file) => !covered.files.has(file));
  }
};

/** The package.json files above what is covered, which decide how its imports resolve. */
const addManifests = (covered: Covered) => {
  // The set visits what is added while it is walked, whose own are the same ones.
  for (const file of covered.files) {
    for (const manifest of manifestsAbove(file)) {
      // The root's is compared by value.
      if (manifest !== MANIFEST) {
        covered.files.add(manifest);
      }
    }
  }
};

/** Unread when a covered file would load packages from a node_modules the repository holds. */
const refuseInstalled = (tree: Tree, covered: Covered) => {
  const holding = new Set(
    [...tree.files.keys()].flatMap((file) => {
      const match = INSTALLED.exec(file);
      return match === null ? [] : [match.groups?.folder ?? "."];
    })
  );
  const folder = [...covered.files]
    .flatMap(foldersAbove)
    .find((each) => holding.has(each));
  if (folder !== undefined) {
    throw new UnreadError(
      `${path.posix.join(folder, "node_modules")} is in the repository`
    );
  }
};

const coveredIn = (tree: Tree): Covered => {
  const settings = settingsOf(tree);
  const covered: Covered = {
    commands: new Set(COMMANDS),
    files: new Set([...ALONE, ...settings]),
    packages: new Set(),
    unread: undefined,
  };
  const attempt = (step: () => void) => {
    try {
      step();
    } catch (error) {
      if (error instanceof UnreadError) {
        covered.unread ??= error.message;
      } else if (error instanceof UnparsedError) {
        covered.unread ??= `${error.path}:${error.line} does not parse`;
      } else {
        throw error;
      }
    }
  };
  attempt(() => {
    const named = followCommands(tree, covered);
    const scripts = SCRIPTS.filter((file) => tree.files.has(file));
    const starts = [...scripts, ...named, ...settings];
    followImports(tree, starts, covered);
  });
  attempt(() => {
    refusePathSettings(tree);
  });
  addManifests(covered);
  attempt(() => {
    refuseInstalled(tree, covered);
  });
  return covered;
};

/** The checks' own code, or what a change does to it: any of that means a merge by hand. */
export interface ChecksCode {
  /** The files, sorted; a part of one, or what else to know of it, in brackets after it. */
  readonly files: readonly string[];
  /** Why there may be more; undefined when every file was found. */
  readonly unread: string | undefined;
}

/** The files covered at `commit`, those there. */
export const checksCodeAt = (root: string, commit: string): ChecksCode => {
  const tree = treeAt(root, commit);
  const { files, unread } = coveredIn(tree);
  return {
    files: [...files].filter((file) => tree.files.has(file)).toSorted(),
    unread,
  };
};

const union = <A>(sets: readonly ReadonlySet<A>[]): ReadonlySet<A> =>
  new Set(sets.flatMap((set) => [...set]));

/**
 * What `head` changes, since it left `base`, of the code the checks run at `base` or at `head`: a
 * file added, changed, taken away or renamed, and a setting whose value differs. A file only the
 * change's checks run is named too when it is as it was, since nobody has read it as theirs.
 */
export const checksCodeChanged = (
  root: string,
  base: string,
  head: string
): ChecksCode => {
  const [tip, change] = [commitOf(root, base), commitOf(root, head)];
  let start: string;
  try {
    start = git(root, ["merge-base", tip, change]).toString().trim();
  } catch {
    return { files: [], unread: "no commit in common with its base" };
  }
  const after = treeAt(root, change);
  const before = treeAt(root, start);
  const theirs = coveredIn(after);
  const atStart = coveredIn(before);
  const atTip = tip === start ? atStart : coveredIn(treeAt(root, tip));
  const sides = [theirs, atTip];
  const files = union(sides.map((side) => side.files));
  const known = union([atStart.files, atTip.files]);
  const changed = [...files].flatMap((file) => {
    if (stateOf(before, file) !== stateOf(after, file)) {
      return [file];
    }
    return known.has(file) || !after.files.has(file)
      ? []
      : [`${file} (newly covered)`];
  });
  // Covered wherever they are: each says where other files are.
  for (const [state, name] of after.leading) {
    if (!before.leading.has(state) && !changed.includes(name)) {
      changed.push(`${name} (a link, or in node_modules)`);
    }
  }
  let unread = theirs.unread ?? atTip.unread;
  try {
    changed.push(
      ...settingsChanged(before, after, {
        commands: union([STARTED_BY, ...sides.map((side) => side.commands)]),
        files,
        packages: union(sides.map((side) => side.packages)),
      })
    );
  } catch (error) {
    if (!(error instanceof UnreadError)) {
      throw error;
    }
    unread ??= error.message;
  }
  return { files: changed.toSorted(), unread };
};
