// What the gates read: git's objects, never the working tree. A file is an entry of a commit's tree
// or of the index, named by the exact bytes git stores for its path, and its bytes are the blob's.
// So a symlink is the blob of its own (mode 120000, the link's text) and is never followed, and
// where the checkout is, what its folder is called, how the file system folds case or normalises
// Unicode, and git's diff settings make no difference. Paths go through as NUL-separated bytes.
import { isUtf8 } from "node:buffer";
import { spawnSync } from "node:child_process";

/** A file as git records it. */
export interface Entry {
  /** The path's bytes, exactly as git stores them. */
  readonly path: Buffer;
  /** The path for reports; lossy when the path is not UTF-8 (`exact` says whether it is). */
  readonly name: string;
  /** Whether `name` is the path exactly: the path's bytes are UTF-8. */
  readonly exact: boolean;
  readonly mode: string;
  readonly oid: string;
}

export const SYMLINK = "120000";
export const GITLINK = "160000";

/** git's output as bytes; throws with git's message when it fails. */
export const git = (
  root: string,
  args: readonly string[],
  input?: Buffer | string
): Buffer => {
  // A replace ref could put other bytes behind an object id; the gates read what was committed.
  const run = spawnSync("git", ["--no-replace-objects", ...args], {
    cwd: root,
    input,
    maxBuffer: 2 * 1024 * 1024 * 1024,
  });
  if (run.error !== undefined) {
    throw run.error;
  }
  if (run.status !== 0) {
    throw new Error(
      `git ${args.join(" ")}: ${run.stderr.toString("utf-8").trim()}`
    );
  }
  return run.stdout;
};

/** The entry for a path's bytes, a mode and a blob. */
export const entryOf = (path: Buffer, mode: string, oid: string): Entry => {
  const exact = isUtf8(path);
  return { exact, mode, name: path.toString("utf-8"), oid, path };
};

/** NUL-terminated records of `bytes`, each split at its first tab into header and path. */
const records = (bytes: Buffer): [string, Buffer][] => {
  const found: [string, Buffer][] = [];
  let start = 0;
  while (start < bytes.length) {
    const end = bytes.indexOf(0, start);
    const record = bytes.subarray(start, end === -1 ? bytes.length : end);
    const tab = record.indexOf(9);
    found.push([
      record.subarray(0, tab).toString("latin1"),
      Buffer.from(record.subarray(tab + 1)),
    ]);
    start = end === -1 ? bytes.length : end + 1;
  }
  return found;
};

/** The commit `rev` names, as a full id. */
export const commitOf = (root: string, rev: string): string =>
  git(root, ["rev-parse", "--verify", "--end-of-options", `${rev}^{commit}`])
    .toString("latin1")
    .trim();

/** Every file path of `commit`'s tree, including submodule gitlinks (which hold no bytes here). */
export const treeEntries = (root: string, commit: string): Entry[] =>
  records(git(root, ["ls-tree", "-r", "-z", "--full-tree", commit])).flatMap(
    ([header, path]) => {
      const [mode = "", type = "", oid = ""] = header.split(" ");
      return type === "blob" || mode === GITLINK
        ? [entryOf(path, mode, oid)]
        : [];
    }
  );

/** Every file path of the index, including submodule gitlinks (which hold no bytes here). */
export const indexEntries = (root: string): Entry[] =>
  records(git(root, ["ls-files", "--stage", "-z"])).flatMap(
    ([header, path]) => {
      const [mode = "", oid = ""] = header.split(" ");
      return [entryOf(path, mode, oid)];
    }
  );

/** Whether `path` appeared in any commit reachable from `commit`. */
export const pathHasHistory = (
  root: string,
  commit: string,
  path: string
): boolean =>
  git(root, ["log", "--format=%H", "--end-of-options", commit, "--", path])
    .length > 0;

/** The bytes of each blob, read with one `git cat-file --batch`. */
export const readBlobs = (
  root: string,
  oids: Iterable<string>
): Map<string, Buffer> => {
  const wanted = [...new Set(oids)];
  const found = new Map<string, Buffer>();
  if (wanted.length === 0) {
    return found;
  }
  const out = git(root, ["cat-file", "--batch"], `${wanted.join("\n")}\n`);
  let at = 0;
  for (const oid of wanted) {
    const newline = out.indexOf(10, at);
    const [id = "", type = "", size = ""] = out
      .subarray(at, newline)
      .toString("latin1")
      .split(" ");
    if (type !== "blob" || id !== oid) {
      throw new Error(
        `git cat-file: ${oid} is not a blob (${type || "missing"})`
      );
    }
    const start = newline + 1;
    const end = start + Number(size);
    found.set(oid, Buffer.from(out.subarray(start, end)));
    // The object, then one newline.
    at = end + 1;
  }
  return found;
};

/** The one entry at exactly `path` (as bytes), or nothing. */
export const entryAt = (
  entries: readonly Entry[],
  path: Buffer
): Entry | undefined => entries.find((each) => each.path.equals(path));
