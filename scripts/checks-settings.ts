// The settings that decide what check:public and lint:counts load and run (checks-code.ts): the
// files pnpm and Node read at the root, any change of which counts, and, by value, what the root's
// package.json and pnpm-lock.yaml say of the checks, which other changes touch for reasons of
// their own.
import path from "node:path";

import { Schema } from "effect";
import { parseAllDocuments } from "yaml";

import {
  jsonAt,
  MANIFEST,
  objectOf,
  stateOf,
  textOf,
  textsOf,
  UnreadError,
} from "./checks-tree.ts";
import type { JsonObject, Tree } from "./checks-tree.ts";

const decodeJson = Schema.decodeUnknownSync(Schema.Json);
const LOCKFILE = "pnpm-lock.yaml";
const SETTINGS =
  /^(?:pnpm-workspace\.yaml|\.npmrc|\.node-version|\.pnpmfile\.[^/]+)$/u;
const FIELDS = [
  "dependenciesMeta",
  "devEngines",
  "engines",
  "exports",
  "imports",
  "main",
  "name",
  "packageManager",
  "pnpm",
  "resolutions",
  "type",
];
const KINDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];
/** A version that is a place in the repository. */
const LOCAL = /^(?:(?:link|file|portal|workspace):|\.{0,2}\/|~\/)/u;
/** The same in the text of a setting. */
const LOCAL_WITHIN = /\b(?:link|file|portal|workspace):[^\s"',]/u;
/** The package of the repository that has the dependency's own name. */
const SAME_NAME = /^workspace:(?:[*^~]|[\^~]?\d[\w.-]*)$/u;

/** The settings files at the root of `tree`. */
export const settingsOf = (tree: Tree): string[] =>
  [...tree.files.keys()].filter((file) => SETTINGS.test(file));

/**
 * How a package.json gets `name`: from the repository's package of that name (`true`), or from
 * elsewhere (`false`). Any other place in the repository is not followed.
 */
export const isWorkspace = (
  manifest: JsonObject,
  file: string,
  name: string
): boolean =>
  KINDS.map((kind) => textOf(objectOf(manifest[kind])[name])).some(
    (version) => {
      if (LOCAL.test(version) && !SAME_NAME.test(version)) {
        throw new UnreadError(`${file} takes a package from a path`);
      }
      return SAME_NAME.test(version);
    }
  );

/** Unread when a setting for every package points into the repository, which is not followed. */
export const refusePathSettings = (tree: Tree): void => {
  const { pnpm = null, resolutions = null } = jsonAt(tree, MANIFEST);
  if (LOCAL_WITHIN.test(JSON.stringify([pnpm, resolutions]))) {
    throw new UnreadError(`${MANIFEST} takes a package from a path`);
  }
  const workspace = "pnpm-workspace.yaml";
  const text = tree.files.has(workspace)
    ? textsOf(tree, [workspace]).get(workspace)
    : undefined;
  if (text !== undefined && LOCAL_WITHIN.test(text)) {
    throw new UnreadError(`${workspace} takes a package from a path`);
  }
};

/** The documents of a lockfile, as JSON; unread when it does not parse or holds what JSON has not. */
const locksIn = (text: string): JsonObject[] => {
  try {
    return [...parseAllDocuments(text)].map((document) => {
      const [error] = document.errors;
      if (error !== undefined) {
        throw error;
      }
      return objectOf(decodeJson(document.toJS()));
    });
  } catch {
    throw new UnreadError(`${LOCKFILE} cannot be read`);
  }
};

/** What the lockfile says each package `names` is, for the package.json of each of `folders`. */
const lockedIn = (
  tree: Tree,
  names: ReadonlySet<string>,
  folders: readonly string[]
): ReadonlyMap<string, string> => {
  const text = tree.files.has(LOCKFILE)
    ? (textsOf(tree, [LOCKFILE]).get(LOCKFILE) ?? "")
    : "";
  const locks = locksIn(text);
  const said = (name: string) =>
    locks.flatMap((lock) =>
      folders.flatMap((folder) =>
        KINDS.map((kind) => {
          const importer = objectOf(objectOf(lock.importers)[folder]);
          const entry = objectOf(objectOf(importer[kind])[name]);
          // `4.2.1(peer@1.0.0)`: its package is listed without the peers.
          const [version] = textOf(entry.version).split("(");
          const key = `${name}@${version}`;
          return [entry, objectOf(lock.packages)[key] ?? null];
        })
      )
    );
  return new Map([...names].map((name) => [name, JSON.stringify(said(name))]));
};

/** What a change touches of the settings compared by value, as `<file> (<what>)`. */
export const settingsChanged = (
  before: Tree,
  after: Tree,
  {
    commands,
    files,
    packages,
  }: {
    readonly commands: ReadonlySet<string>;
    readonly files: ReadonlySet<string>;
    readonly packages: ReadonlySet<string>;
  }
): string[] => {
  const changed = new Set<string>();
  if (stateOf(before, MANIFEST) !== stateOf(after, MANIFEST)) {
    const [was, is] = [jsonAt(before, MANIFEST), jsonAt(after, MANIFEST)];
    const compare = (a: JsonObject, b: JsonObject, keys: Iterable<string>) => {
      for (const key of keys) {
        // As text, since the order of `exports` decides too.
        if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) {
          changed.add(`${MANIFEST} (${key})`);
        }
      }
    };
    compare(was, is, FIELDS);
    compare(objectOf(was.scripts), objectOf(is.scripts), commands);
    for (const kind of KINDS) {
      compare(objectOf(was[kind]), objectOf(is[kind]), packages);
    }
  }
  if (stateOf(before, LOCKFILE) !== stateOf(after, LOCKFILE)) {
    const folders = [
      ".",
      ...[...files].flatMap((file) =>
        path.posix.basename(file) === MANIFEST ? [path.posix.dirname(file)] : []
      ),
    ];
    const was = lockedIn(before, packages, folders);
    for (const [name, said] of lockedIn(after, packages, folders)) {
      if (was.get(name) !== said) {
        changed.add(`${LOCKFILE} (${name})`);
      }
    }
  }
  return [...changed];
};
