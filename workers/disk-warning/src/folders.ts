import { execFile } from "node:child_process";
import { lstat, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import { Effect, Option, Schema } from "effect";

import type { Total } from "./pressure.ts";
import { Group } from "./pressure.ts";

// Only installation-owned paths. No caller or setting can choose a file to
// measure. No names from the filesystem reach state, logs or a notification.
const Folder = Schema.Struct({ group: Group, path: Schema.NonEmptyString });
const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Folder))
);

const roots = async (spec: string) => {
  const target = spec.startsWith("~/")
    ? path.join(homedir(), spec.slice(2))
    : spec;
  const parent = path.dirname(target);
  const prefix = path.basename(target);
  if (
    !path.isAbsolute(target) ||
    parent === "/" ||
    path.resolve(target) !== target
  ) {
    return null;
  }
  if (!prefix.endsWith("*")) {
    return [target];
  }
  if (prefix.length < 3) {
    return null;
  }
  const children = await readdir(parent, { withFileTypes: true });
  return children
    .filter(
      (entry) =>
        entry.isDirectory() && entry.name.startsWith(prefix.slice(0, -1))
    )
    .map((entry) => path.join(parent, entry.name));
};

const checkedPaths = async (spec: string) => {
  const paths = await roots(spec);
  if (!paths || paths.length > 512) {
    return null;
  }
  const root = await lstat("/");
  const stats = await Promise.all(paths.map(async (dir) => await lstat(dir)));
  return stats.some(
    (stat) =>
      !stat.isDirectory() ||
      (process.platform === "linux" && stat.dev !== root.dev)
  )
    ? null
    : paths;
};

const total = (folder: typeof Folder.Type) =>
  Effect.gen(function* measureFolder() {
    const paths = yield* Effect.tryPromise(
      async () => await checkedPaths(folder.path)
    );
    if (!paths) {
      return null;
    }
    if (paths.length === 0) {
      return { group: folder.group, bytes: 0 };
    }
    const linux = process.platform === "linux";
    const stdout = yield* Effect.callback<string>((resume) => {
      const child = execFile(
        "/usr/bin/nice",
        [
          "-n",
          "19",
          ...(linux ? ["/usr/bin/ionice", "-c", "3"] : []),
          "/usr/bin/du",
          "-skcx",
          ...paths,
        ],
        {
          timeout: 5000,
          killSignal: "SIGKILL",
          maxBuffer: 131_072,
          env: { LC_ALL: "C" },
        },
        (error, output) => {
          resume(Effect.succeed(error === null ? output : ""));
        }
      );
      return Effect.sync(() => {
        child.kill();
      });
    });
    if (!stdout) {
      return null;
    }
    const count = Number(stdout.trimEnd().split("\n").at(-1)?.split("\t")[0]);
    const bytes = count * 1024;
    return Number.isSafeInteger(bytes) && bytes >= 0
      ? { group: folder.group, bytes }
      : null;
  });

export const folderList = (source: string) => {
  const parsed = decode(source);
  if (Option.isNone(parsed)) {
    return null;
  }
  const folders = parsed.value;
  return folders.length <= 6 &&
    new Set(folders.map((f) => f.group)).size === folders.length
    ? folders
    : null;
};

export const totals = (folders: readonly (typeof Folder.Type)[]) =>
  Effect.gen(function* readFolders() {
    const rows = yield* Effect.forEach(
      folders,
      (folder) => total(folder).pipe(Effect.orElseSucceed(() => null)),
      { concurrency: 1 }
    );
    return rows.filter((row) => row !== null);
  });

// Keep the last trustworthy size when a group is temporarily unreadable.
export const mergeSizes = (
  previous: readonly Total[],
  current: readonly Total[]
) => [
  ...previous.filter((old) => !current.some((row) => row.group === old.group)),
  ...current,
];
