// One job in a virtual machine of its own, by a program whoever runs the engine names
// (GITHUB_RUNNER_VM). It is the whole of what this worker knows about virtual machines:
//
//   stdin   {"jit": GitHub's registration for one job, "repository": "owner/name"}, one JSON document
//   exit 0  a job ran, and the machine is gone
//   exit 75 nothing was started and nothing used up: later. Its first line of output says why
//   other   anything else; the registration may still be listed at GitHub
//
// The registration goes through the pipe and nowhere else: no argument, no environment, no log.
// The program outlives this worker: a restart of the worker, as at an update, ends no job. Until the
// machine is free it answers 75 to whoever asks next, so there is never a second one.
import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Context, Effect, Layer, Redacted } from "effect";

const LATER = 75;
const MOST_WHY = 200;

export type Ended =
  | { readonly how: "failed" }
  | { readonly how: "later"; readonly why: string }
  | { readonly how: "ran" };

export class Machines extends Context.Service<
  Machines,
  {
    /** Runs whichever job of the repository waits. Interrupted, it leaves the machine at work. */
    readonly run: (
      repository: string,
      jit: Redacted.Redacted
    ) => Effect.Effect<Ended>;
  }
>()("github-runner/Machines") {}

/** A file without a name for what the program says: a pipe would break when this worker ends. */
const openNameless = () => {
  const folder = mkdtempSync(path.join(tmpdir(), "github-runner-"));
  try {
    return openSync(path.join(folder, "said"), "w+", 0o600);
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
};

/** The first line, as plain text. */
const firstLine = (file: number) => {
  const read = Buffer.alloc(4 * MOST_WHY);
  const length = readSync(file, read, 0, read.length, 0);
  const [line = ""] = read.toString("utf-8", 0, length).split("\n");
  return line.replaceAll(/[^\u0020-\u007E]/gu, "?").slice(0, MOST_WHY);
};

const endedOf = (code: number | null, file: number): Ended => {
  if (code === 0) {
    return { how: "ran" };
  }
  return code === LATER
    ? { how: "later", why: firstLine(file) || "it gave no reason" }
    : { how: "failed" };
};

export const machinesBy = ([command, ...args]: readonly [
  string,
  ...string[],
]) =>
  Layer.succeed(Machines, {
    // It throws when there is no room for a file: the machine's loop takes that for a failure.
    run: (repository, jit) =>
      Effect.callback<Ended>((resume) => {
        const said = openNameless();
        // In a group of its own, so that a signal to this worker's group passes it by.
        const child = spawn(command, args, {
          detached: true,
          stdio: ["pipe", said, "ignore"],
        });
        child.unref();
        child.on("error", () => {
          closeSync(said);
          resume(Effect.succeed({ how: "failed" }));
        });
        child.on("exit", (code) => {
          const ended = endedOf(code, said);
          closeSync(said);
          resume(Effect.succeed(ended));
        });
        child.stdin?.on("error", () => {
          // A program that ended before it read its order says so by its exit code.
        });
        child.stdin?.end(
          JSON.stringify({ jit: Redacted.value(jit), repository })
        );
      }),
  });
