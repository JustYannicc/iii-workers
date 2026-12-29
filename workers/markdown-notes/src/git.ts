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
