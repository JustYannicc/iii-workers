// The `git` binary, as Effects. The vault's repository is plain Git on disk, so every step is a
// git command; nothing here knows about notes. Its stderr can name paths, so it stays off wide
// events: a failure carries the command's verb and exit code only.
import { execFile } from "node:child_process";

import { Effect, Schema } from "effect";

import { FolderUnavailable } from "./contract/failures.ts";

export class GitFailed extends Schema.TaggedError<GitFailed>()("GitFailed", {
  command: Schema.String,
  exit: Schema.Int,
}) {
  override get message() {
    return `git ${this.command} failed (exit ${this.exit})`;
  }
}

/** A Git failure as the caller sees it. */
export const gitUnavailable = (failure: GitFailed) =>
  new FolderUnavailable({ code: `git-${failure.command}-${failure.exit}` });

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

// Git must not ask, page, sign, or read the user's or system's configuration: the repository's
// behaviour is the worker's alone.
const ENV = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_PAGER: "cat",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_LITERAL_PATHSPECS: "1",
  LC_ALL: "C",
};

/** The process's exit code: 0 when it succeeded, -1 when it did not run. */
const exitOf = (problem: { readonly code?: unknown } | null) => {
  if (problem === null) {
    return 0;
  }
  return typeof problem.code === "number" ? problem.code : -1;
};

/** Runs `git -C <dir> <args>`, failing with GitFailed on an exit code not accepted. */
export const git = (
  dir: string,
  args: readonly string[],
  options: GitOptions = {}
): Effect.Effect<GitResult, GitFailed> =>
  Effect.callback<GitResult, GitFailed>((resume) => {
    const child = execFile(
      "git",
      ["-C", dir, ...args],
      {
        encoding: "buffer",
        env: { ...process.env, ...ENV, ...options.env },
        maxBuffer: 512 * 1024 * 1024,
      },
      (problem, stdout) => {
        const exit = exitOf(problem);
        if (exit === 0 || options.accept?.includes(exit) === true) {
          resume(Effect.succeed({ exit, stdout }));
        } else {
          resume(Effect.fail(new GitFailed({ command: args[0] ?? "", exit })));
        }
      }
    );
    if (options.input !== undefined) {
      child.stdin?.end(options.input);
    }
    return Effect.sync(() => {
      child.kill();
    });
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

/**
 * Those of the paths an ignore rule keeps out of the vault, whatever its source: a .gitignore in
 * any folder, .git/info/exclude or an excludes file. A file tracked already is not one of them.
 * The paths may not exist; none may lead through a symlink.
 */
export const ignoredOf = (dir: string, paths: readonly string[]) =>
  paths.length === 0
    ? Effect.succeed<ReadonlySet<string>>(new Set())
    : gitFields(dir, ["check-ignore", "-z", "--stdin"], {
        accept: [1],
        // It takes no literal pathspecs; after `./` nothing in a name is read as one.
        env: { GIT_LITERAL_PATHSPECS: "0" },
        input: paths.map((path) => `./${path}\0`).join(""),
      }).pipe(
        Effect.map(
          (found): ReadonlySet<string> =>
            new Set(found.map((path) => path.slice(2)))
        )
      );
