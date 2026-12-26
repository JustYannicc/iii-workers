// A commit's files as checks-code.ts reads them, all from git's objects, and the error that says a
// side of a change cannot be followed to the end.
import path from "node:path";

import { Schema } from "effect";

import { readBlobs, SYMLINK, treeEntries } from "./git-objects.ts";
import type { Entry } from "./git-objects.ts";

export const MANIFEST = "package.json";

/** Why what the checks run could not all be found: names of files, never what is in them. */
export class UnreadError extends Error {
  override readonly name = "UnreadError";
}

/** A commit's files, by path. */
export interface Tree {
  readonly root: string;
  readonly files: ReadonlyMap<string, Entry>;
  /** Every link and every path in a node_modules folder: what each is, with its name for reports. */
  readonly leading: ReadonlyMap<string, string>;
  /** The texts read so far, by blob. */
  readonly texts: Map<string, string>;
}

const leads = ({ mode, name }: Entry): boolean =>
  mode === SYMLINK || name.split("/").includes("node_modules");

export const treeAt = (root: string, commit: string): Tree => {
  const entries = treeEntries(root, commit);
  return {
    files: new Map(
      entries.flatMap((entry) =>
        entry.exact ? [[entry.name, entry] as const] : []
      )
    ),
    leading: new Map(
      entries
        .filter(leads)
        .map(({ mode, name, oid, path: bytes }) => [
          `${mode} ${oid} ${bytes.toString("hex")}`,
          name,
        ])
    ),
    root,
    texts: new Map(),
  };
};

/** What `tree` has at `file`, to compare with another's. */
export const stateOf = ({ files }: Tree, file: string): string => {
  const entry = files.get(file);
  return `${entry?.mode} ${entry?.oid}`;
};

/** Whether `tree` has a file at `file`, not a link or a submodule. */
export const isFile = (tree: Tree, file: string): boolean =>
  tree.files.get(file)?.mode.startsWith("100") === true;

/** The texts of `files`; one that is no regular file there, such as a link, is unread. */
export const textsOf = (
  tree: Tree,
  files: readonly string[]
): ReadonlyMap<string, string> => {
  const entries = files.map((file) => {
    const entry = tree.files.get(file);
    if (entry === undefined || !isFile(tree, file)) {
      throw new UnreadError(`${file} is not a file there`);
    }
    return entry;
  });
  const unknown = entries.flatMap(({ oid }) =>
    tree.texts.has(oid) ? [] : [oid]
  );
  for (const [oid, bytes] of readBlobs(tree.root, unknown)) {
    tree.texts.set(oid, bytes.toString());
  }
  return new Map(
    entries.map(({ name, oid }) => [name, tree.texts.get(oid) ?? ""])
  );
};

export type JsonObject = Readonly<Record<string, Schema.Json>>;
const JsonObjectSchema = Schema.Record(Schema.String, Schema.Json);
const isObject = Schema.is(JsonObjectSchema);
const isText = Schema.is(Schema.String);
const parsed = Schema.decodeUnknownSync(
  Schema.fromJsonString(JsonObjectSchema)
);

/** `value` when it is an object, else an empty one. */
export const objectOf = (value: Schema.Json | undefined): JsonObject =>
  isObject(value) ? value : {};

/** `value` when it is a string, else an empty one. */
export const textOf = (value: Schema.Json | undefined): string =>
  isText(value) ? value : "";

/** A JSON file of `tree` that holds an object; empty when it is not there. */
export const jsonAt = (tree: Tree, file: string): JsonObject => {
  if (!tree.files.has(file)) {
    return {};
  }
  const text = textsOf(tree, [file]).get(file) ?? "";
  try {
    return parsed(text);
  } catch {
    throw new UnreadError(`${file} cannot be read`);
  }
};

/** The folders `file` is in, the nearest first and the root (`.`) last. */
export const foldersAbove = (file: string): string[] => {
  const folder = path.posix.dirname(file);
  return folder === "." ? ["."] : [folder, ...foldersAbove(folder)];
};

/** The package.json in each folder `file` is in, the nearest first, there or not. */
export const manifestsAbove = (file: string): string[] =>
  foldersAbove(file).map((folder) => path.posix.join(folder, MANIFEST));
