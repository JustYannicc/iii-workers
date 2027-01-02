// Starting the `git` binary: with an environment of its own, so that it does the same whoever
// started the worker, and with nothing of the machine's or the user's configuration.
import { execFile } from "node:child_process";

import { Effect, Predicate } from "effect";

export interface Started {
  readonly stdout: Buffer;
  /** 0 when it succeeded, -1 when it did not run. */
  readonly exit: number;
}

/** What git is given of the worker's environment: where programs and the person's ignore rules are. */
const PASSED = ["HOME", "LANG", "PATH", "XDG_CONFIG_HOME"] as const;

// Git must not ask, page, sign, or read the user's or system's configuration: the repository's
// behaviour is the worker's alone.
const ENV = {
  GIT_ATTR_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_LITERAL_PATHSPECS: "1",
  GIT_PAGER: "cat",
  GIT_TERMINAL_PROMPT: "0",
  LC_ALL: "C",
};

const passed = () =>
  Object.fromEntries(
    PASSED.flatMap((name) => {
      const value = process.env[name];
      return value === undefined ? [] : [[name, value]];
    })
  );

const exitOf = (problem: { readonly code?: unknown } | null) => {
  if (problem === null) {
    return 0;
  }
  return Predicate.isNumber(problem.code) ? problem.code : -1;
};

/**
 * Runs `git <args>` in `dir` with the repository `repository`, which it is told by name: so it never
 * looks for one, neither further up nor in the folder itself.
 */
export const startGit = (
  dir: string,
  repository: string,
  args: readonly string[],
  options: {
    readonly env?: Readonly<Record<string, string>> | undefined;
    readonly input?: Buffer | string | undefined;
  } = {}
): Effect.Effect<Started> =>
  Effect.callback<Started>((resume) => {
    const child = execFile(
      "git",
      ["-C", dir, ...args],
      {
        encoding: "buffer",
        env: {
          ...passed(),
          ...ENV,
          GIT_DIR: repository,
          GIT_WORK_TREE: dir,
          ...options.env,
        },
        maxBuffer: 512 * 1024 * 1024,
      },
      (problem, stdout) => {
        resume(Effect.succeed({ exit: exitOf(problem), stdout }));
      }
    );
    if (options.input !== undefined) {
      child.stdin?.end(options.input);
    }
    return Effect.sync(() => {
      child.kill();
    });
  });
