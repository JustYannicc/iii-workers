// GitHub's own command line tool, gh, signing a person in: it asks GitHub for a code, connect shows
// that code on the person's row, and gh waits for the token until they entered it at GitHub. The
// sign-in is gh's own, with the scopes the declaration names, so nobody registers an app.
//
// gh runs with nothing of this process's but PATH: a folder of its own, made for one sign-in and gone after
// it, holds its settings and, for the moment between the two calls, the token. gh writes the token
// nowhere else, and neither its output nor the code is ever logged.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Context, Deferred, Effect, Layer, Option, Redacted } from "effect";
import type { Scope } from "effect";

import { GitHubCliFailed } from "./github-cli-failed.ts";

/** Where the person enters the code. */
export const GITHUB_DEVICE_PAGE = "https://github.com/login/device";

/** How long gh may take to show its code, and how long GitHub keeps one. */
const CODE_WITHIN = "30 seconds";
const CODE_LASTS = "15 minutes";
/** The most of gh's output that is read: its lines are a few hundred bytes. */
const MOST_OUTPUT = 16 * 1024;

const CODE = /\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/u;
const TOKEN = /^gh[a-z]_[A-Za-z0-9_]{16,}$/u;

/** Asked of gh for a token that lasts: with one that ends, gh alone could renew it. */
const SETTINGS = 'version: "1"\nexpiring_credentials: disabled\n';

const failed = (why: GitHubCliFailed["why"]) => new GitHubCliFailed({ why });

export interface CodeShown {
  readonly code: string;
  /** The token, once the person entered the code. */
  readonly token: Effect.Effect<Redacted.Redacted, GitHubCliFailed>;
}

export interface GitHubCliCalls {
  /** Asks GitHub for a code with these scopes. gh and its folder last as long as the scope. */
  readonly signIn: (
    scopes: readonly string[]
  ) => Effect.Effect<CodeShown, GitHubCliFailed, Scope.Scope>;
}

export class GitHubCli extends Context.Service<GitHubCli, GitHubCliCalls>()(
  "connect/GitHubCli"
) {}

/** Where a folder for a sign-in may go: in memory where the machine has such a place. */
const places = () => {
  const runtime = process.env.XDG_RUNTIME_DIR ?? "";
  return path.isAbsolute(runtime) ? [runtime, tmpdir()] : [tmpdir()];
};

/** A folder only this user can enter. */
const folder = Effect.acquireRelease(
  Effect.gen(function* made() {
    for (const place of places()) {
      const at = yield* Effect.tryPromise(async () => {
        const home = await mkdtemp(path.join(place, "connect-gh-"));
        await writeFile(path.join(home, "config.yml"), SETTINGS, {
          mode: 0o600,
        });
        return home;
      }).pipe(Effect.option);
      if (Option.isSome(at)) {
        return at.value;
      }
    }
    return yield* failed("no_folder");
  }),
  (made) =>
    Effect.tryPromise(async () => {
      await rm(made, { force: true, maxRetries: 3, recursive: true });
    }).pipe(
      // What was approved is kept all the same.
      Effect.catch(() =>
        Effect.logError(
          `gh's folder could not be deleted, and a GitHub sign-in may be in it: ${made}`
        )
      )
    )
);

interface Ended {
  /** gh's exit status; null when it never started or a signal ended it. */
  readonly status: number | null;
  readonly missing: boolean;
  readonly output: string;
  /** What gh wrote to stderr: its words to the person, never the token. */
  readonly words: string;
}

interface Running {
  readonly child: ChildProcess;
  readonly ended: Deferred.Deferred<Ended>;
}

/** Starts gh in its folder; `seen` gets all its words to the person so far, each time it adds some. */
const start = (
  gh: string,
  home: string,
  args: readonly string[],
  seen?: (words: string) => void
) =>
  Effect.acquireRelease(
    Effect.gen(function* started() {
      const ended = yield* Deferred.make<Ended>();
      return yield* Effect.sync((): Running => {
        const child = spawn(gh, args, {
          env: {
            BROWSER: "false",
            // On a desktop gh looks for the person's keyring here, and would take their own sign-in
            // from it for the one just made.
            DBUS_SESSION_BUS_ADDRESS: "unix:path=/dev/null",
            GH_CONFIG_DIR: home,
            GH_NO_UPDATE_NOTIFIER: "1",
            GH_PROMPT_DISABLED: "1",
            GH_TELEMETRY: "false",
            HOME: home,
            NO_COLOR: "1",
            PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
          },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        let words = "";
        const end = (status: number | null, missing: boolean) => {
          Deferred.doneUnsafe(
            ended,
            Effect.succeed({ missing, output, status, words })
          );
        };
        child.once("error", () => {
          end(null, true);
        });
        child.once("close", (status) => {
          end(status, false);
        });
        // Not started at all, as with no file handles left: then it has no output either.
        if (child.pid !== undefined) {
          child.stdout.setEncoding("utf-8").on("data", (chunk: string) => {
            output = (output + chunk).slice(0, MOST_OUTPUT);
          });
          child.stderr.setEncoding("utf-8").on("data", (chunk: string) => {
            words = (words + chunk).slice(0, MOST_OUTPUT);
            seen?.(words);
          });
        }
        return { child, ended };
      });
    }),
    // Gone before its folder is: gh could write there until it ended.
    ({ child, ended }) =>
      Effect.sync(() => child.kill("SIGKILL")).pipe(
        Effect.andThen(Deferred.await(ended)),
        Effect.timeout("5 seconds"),
        Effect.ignore
      )
  );

/** The token gh keeps in its folder, asked of gh itself. */
const tokenIn = (gh: string, home: string) =>
  Effect.scoped(
    Effect.gen(function* tokenKept() {
      const { ended } = yield* start(gh, home, [
        "auth",
        "token",
        "--hostname",
        "github.com",
      ]);
      const { output, status } = yield* Deferred.await(ended);
      const token = output.trim();
      return status === 0 && TOKEN.test(token)
        ? Redacted.make(token)
        : yield* failed("broken");
    })
  ).pipe(
    Effect.timeout(CODE_WITHIN),
    Effect.mapError(() => failed("broken"))
  );

/**
 * Why gh ended without a token, by its own words: its timer for the code starts before connect's.
 * Whatever else timed out was the network.
 */
const endedBy = (words: string) => {
  if (/access_denied/iu.test(words)) {
    return failed("refused");
  }
  return failed(
    /expired_token|authentication timed out/iu.test(words)
      ? "expired"
      : "broken"
  );
};

export const gitHubCliLayer = (gh = "gh") =>
  Layer.succeed(GitHubCli, {
    signIn: Effect.fn("github.cli.signIn")(function* signIn(
      scopes: readonly string[]
    ) {
      const home = yield* folder;
      const shown = yield* Deferred.make<string, GitHubCliFailed>();
      const { ended } = yield* start(
        gh,
        home,
        [
          "auth",
          "login",
          "--hostname",
          "github.com",
          "--web",
          "--git-protocol",
          "https",
          "--skip-ssh-key",
          "--insecure-storage",
          "--clipboard=false",
          "--scopes",
          scopes.join(","),
        ],
        (words) => {
          const [code] = CODE.exec(words) ?? [];
          if (code !== undefined) {
            Deferred.doneUnsafe(shown, Effect.succeed(code));
          }
        }
      );
      const code = yield* Effect.raceFirst(
        Deferred.await(shown),
        Deferred.await(ended).pipe(
          Effect.flatMap(({ missing }) =>
            Effect.fail(failed(missing ? "missing" : "no_code"))
          )
        )
      ).pipe(
        Effect.timeout(CODE_WITHIN),
        Effect.catchTag("TimeoutError", () => Effect.fail(failed("no_code")))
      );
      const token = Deferred.await(ended).pipe(
        Effect.timeout(CODE_LASTS),
        Effect.mapError(() => failed("expired")),
        Effect.flatMap(({ status, words }) =>
          status === 0 ? tokenIn(gh, home) : Effect.fail(endedBy(words))
        )
      );
      return { code, token };
    }),
  });
