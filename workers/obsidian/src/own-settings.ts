// Git here takes only the worker's own settings. The vault's `.git` is a folder on somebody's disk, so
// before each command it is looked at: a folder of its own, there and valid, whose `config` holds nothing but what
// `git init` and the worker write there. With anything else the vault is refused, naming the
// setting, and nothing is changed.
import type { BigIntStats } from "node:fs";
import { lstat } from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";

import { startGit } from "./git-process.ts";

const OWN: ReadonlySet<string> = new Set([
  // `git init`, on one system or another.
  "core.bare",
  "core.filemode",
  "core.ignorecase",
  "core.logallrefupdates",
  "core.precomposeunicode",
  "core.repositoryformatversion",
  "core.symlinks",
  // The worker (folder.ts, staged.ts).
  "core.autocrlf",
  "core.quotepath",
  "gc.auto",
  "obsidian.vault",
  "obsidian.wholefiles",
  // Where a person keeps ignore rules of their own: a list of names, which the worker reads too.
  "core.excludesfile",
]);

/** A file as it is on the disk: no link is followed, and undefined where there is none. */
const statsOf = async (path: string) => {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "ENOENT") {
      return;
    }
    throw error;
  }
};

const stateOf = ({ ctimeNs, ino, mtimeNs, size }: BigIntStats) =>
  [ino, size, mtimeNs, ctimeNs].join(" ");

/**
 * What of a repository is not its own, or the state its `config` is in. Neither for one that is only
 * about to be made (`isNew`).
 */
const lookAt = async (
  dir: string,
  isNew: boolean
): Promise<{ readonly refused?: string; readonly state?: string }> => {
  const at = nodePath.join(dir, ".git");
  try {
    const folder = await statsOf(at);
    if (folder === undefined && isNew) {
      return {};
    }
    if (folder?.isDirectory() !== true) {
      return { refused: ".git" };
    }
    if ((await statsOf(nodePath.join(at, "commondir"))) !== undefined) {
      return { refused: "commondir" };
    }
    const info = await statsOf(nodePath.join(at, "info"));
    if (info !== undefined && !info.isDirectory()) {
      return { refused: "info" };
    }
    const config = await statsOf(nodePath.join(at, "config"));
    if (config === undefined) {
      return {};
    }
    return config.isFile() ? { state: stateOf(config) } : { refused: "config" };
  } catch {
    return { refused: ".git" };
  }
};

/** A setting without the middle of its name, which can be a path or a person's word. */
const named = (key: string) => {
  const parts = key.split(".");
  return parts.length < 3 ? key : `${parts[0]}.*.${parts.at(-1)}`;
};

/** No repository: reading one's `config` as a file needs none. */
const NONE = "/dev/null";

/** The state each folder's `config` was in when it was last read and had only settings of ours. */
const read = new Map<string, string>();

/** The first setting in the vault's `.git` that is not the worker's own; undefined when all are. */
export const foreignSetting = (dir: string, isNew: boolean) =>
  Effect.gen(function* foreignSettingEffect() {
    const { refused, state } = yield* Effect.promise(
      async () => await lookAt(dir, isNew)
    );
    if (
      refused !== undefined ||
      state === undefined ||
      read.get(dir) === state
    ) {
      return refused;
    }
    // Read as a file, from outside the repository, so that none of it counts yet.
    const { exit, stdout } = yield* startGit(nodePath.parse(dir).root, NONE, [
      "config",
      "--file",
      nodePath.join(dir, ".git", "config"),
      "--no-includes",
      "--list",
      "--name-only",
      "-z",
    ]);
    if (exit !== 0) {
      return "config";
    }
    const foreign = stdout
      .toString("utf-8")
      .split("\0")
      .find((key) => key !== "" && !OWN.has(key));
    if (foreign === undefined) {
      read.set(dir, state);
      return;
    }
    return named(foreign);
  });
