// The `git` binary, as Effects. The vault's repository is plain Git on disk, so every step is a
// git command; nothing here knows about notes. Its stderr can name paths, so it stays off wide
// events: a failure carries the command's verb and exit code only.
import nodePath from "node:path";

import { Effect, Schema } from "effect";

import { FolderUnavailable } from "./contract/failures.ts";
import { startGit } from "./git-process.ts";
import { foreignSetting } from "./own-settings.ts";

export class GitFailed extends Schema.TaggedError<GitFailed>()("GitFailed", {
  command: Schema.String,
  exit: Schema.Int,
  /** A setting in the vault's `.git` that is not the worker's own: the command did not run. */
  setting: Schema.optionalKey(Schema.String),
}) {
  override get message() {
    return `git ${this.command} failed (exit ${this.exit})`;
  }
}

/** A Git failure as the caller sees it. */
export const gitUnavailable = ({ command, exit, setting }: GitFailed) =>
  new FolderUnavailable(
    setting === undefined
      ? { code: `git-${command}-${exit}` }
      : { code: "git-settings", setting }
  );

export interface GitOptions {
  /** Bytes for stdin. */
  readonly input?: Buffer | string;
  /** Added to the environment, such as GIT_INDEX_FILE or the author's name and date. */
  readonly env?: Readonly<Record<string, string>>;
  /** Exit codes that are answers, not failures (merge-tree's 1 means "conflicts"). */
  readonly accept?: readonly number[];
}

export interface GitResult {
  readonly stdout: Buffer;
  readonly exit: number;
}

/** Said to every command, whatever the repository's own `config` says. */
const ALWAYS = [
  "core.fsmonitor=false",
  "core.hooksPath=/dev/null",
  "core.attributesFile=/dev/null",
  "commit.gpgSign=false",
].flatMap((setting) => ["-c", setting]);

/** The commands that compare: texts as they are, and never into a repository inside the folder. */
const COMPARES: ReadonlySet<string> = new Set([
  "diff",
  "diff-files",
  "diff-tree",
  "log",
]);

const AS_THEY_ARE = [
  "--no-ext-diff",
  "--no-textconv",
  "--ignore-submodules=all",
];

/** Runs `git <args>` in the vault, failing with GitFailed on an exit code not accepted. */
export const git = (
  dir: string,
  args: readonly string[],
  options: GitOptions = {}
): Effect.Effect<GitResult, GitFailed> =>
  Effect.gen(function* gitEffect() {
    const [command = "", ...rest] = args;
    const setting = yield* foreignSetting(dir, command === "init");
    if (setting !== undefined) {
      return yield* new GitFailed({ command, exit: -1, setting });
    }
    const result = yield* startGit(
      dir,
      nodePath.join(dir, ".git"),
      [
        ...ALWAYS,
        command,
        ...(COMPARES.has(command) ? AS_THEY_ARE : []),
        ...rest,
      ],
      options
    );
    return result.exit === 0 || options.accept?.includes(result.exit) === true
      ? result
      : yield* new GitFailed({ command, exit: result.exit });
  });

/** stdout as text without the final newline. */
export const gitText = (
  dir: string,
  args: readonly string[],
  options: GitOptions = {}
) =>
  git(dir, args, options).pipe(
    Effect.map(({ stdout }) => stdout.toString("utf-8").replace(/\n$/u, ""))
  );

/** stdout split on NUL, empty parts removed (`-z` output). */
export const gitFields = (
  dir: string,
  args: readonly string[],
  options: GitOptions = {}
) =>
  git(dir, args, options).pipe(
    Effect.map(({ stdout }) =>
      stdout
        .toString("utf-8")
        .split("\0")
        .filter((field) => field !== "")
    )
  );

// Keeps a byte order mark, which is part of a name like any other character.
const names = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * File names from `-z` output. A name is bytes, and one that is not UTF-8 (Latin-1, from an old
 * archive) can be neither text here nor a path on a device: those come apart, as they can be shown.
 */
export const gitNames = (
  dir: string,
  args: readonly string[],
  options: GitOptions = {}
) =>
  git(dir, args, options).pipe(
    Effect.map(({ stdout }) => {
      const read: string[] = [];
      const unreadable: string[] = [];
      let from = 0;
      for (
        let end = stdout.indexOf(0, from);
        end !== -1;
        end = stdout.indexOf(0, from)
      ) {
        const name = stdout.subarray(from, end);
        try {
          read.push(names.decode(name));
        } catch {
          unreadable.push(name.toString("utf-8"));
        }
        from = end + 1;
      }
      return { read, unreadable };
    })
  );
