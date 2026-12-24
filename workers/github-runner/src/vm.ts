// One job in a virtual machine of its own, by a program whoever runs the engine names
// (GITHUB_RUNNER_VM). It is the whole of what this worker knows about virtual machines:
//
//   stdin   {"jit": GitHub's registration for one job, "repository": "owner/name"}, one JSON document
//   exit 0  a job ran, and the machine is gone
//   exit 75 nothing was started and nothing used up: later
//   other   anything else; the registration may still be listed at GitHub
//
// The registration goes through the pipe and nowhere else: no argument, no environment, no log.
import { spawn } from "node:child_process";

import { Context, Effect, Layer, Redacted } from "effect";

const LATER = 75;

export type Ended = "failed" | "later" | "ran";

export class Machines extends Context.Service<
  Machines,
  {
    /** Runs whichever job of the repository waits. Interrupting it ends the machine. */
    readonly run: (
      repository: string,
      jit: Redacted.Redacted
    ) => Effect.Effect<Ended>;
  }
>()("github-runner/Machines") {}

const endedOf = (code: number | null): Ended => {
  if (code === 0) {
    return "ran";
  }
  return code === LATER ? "later" : "failed";
};

export const machinesBy = ([command, ...args]: readonly [
  string,
  ...string[],
]) =>
  Layer.succeed(Machines, {
    run: (repository, jit) =>
      Effect.callback<Ended>((resume) => {
        const child = spawn(command, args, {
          stdio: ["pipe", "ignore", "ignore"],
        });
        child.on("error", () => {
          resume(Effect.succeed("failed"));
        });
        child.on("close", (code) => {
          resume(Effect.succeed(endedOf(code)));
        });
        child.stdin.on("error", () => {
          // A program that ended before it read its order says so by its exit code.
        });
        child.stdin.end(
          JSON.stringify({ jit: Redacted.value(jit), repository })
        );
        return Effect.callback<null>((gone) => {
          if (child.exitCode !== null || child.signalCode !== null) {
            gone(Effect.succeed(null));
            return;
          }
          child.on("close", () => {
            gone(Effect.succeed(null));
          });
          child.kill("SIGTERM");
        }).pipe(Effect.timeoutOption("45 seconds"), Effect.asVoid);
      }),
  });
