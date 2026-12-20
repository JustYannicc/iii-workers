// One program of the host run to its end, and how it ended: the container program, for every
// step of a job. Tests run the worker's steps on a stand-in for it (Executor).
import { spawn } from "node:child_process";

import { Effect } from "effect";

/** How one program ended. `ok` is exit code 0 within its time. */
export interface Ran {
  readonly ok: boolean;
  readonly stdout: string;
  /** Its exit code; null when it was ended by a signal or never started. */
  readonly code: number | null;
  /** True when it was ended for running past its time. */
  readonly timedOut: boolean;
  /** The last line it wrote to standard error, or how it was ended. */
  readonly says: string;
  readonly ms: number;
}

export interface RunOptions {
  readonly seconds: number;
  /** Standard output beyond this many bytes is dropped. Default 64 MiB. */
  readonly maxBytes?: number;
}

export const overTime = (seconds: number) =>
  `It did not finish within ${seconds} seconds.`;

const lastLine = (text: string) =>
  (text.trim().split("\n").pop() ?? "")
    .replace(/^ERROR:\s*/u, "")
    .slice(0, 400);

/** Run one host program to its end. Interrupting the Effect kills it. */
export const execute = (
  command: string,
  args: readonly string[],
  options: RunOptions
): Effect.Effect<Ran> =>
  Effect.callback<Ran>((resume) => {
    const started = Date.now();
    const limit = options.maxBytes ?? 64 * 1024 * 1024;
    const out: Buffer[] = [];
    let size = 0;
    let err = "";
    let ended = false;
    const child = spawn(command, [...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const finish = (
      ok: boolean,
      says: string,
      code: number | null = null,
      timedOut = false
    ) => {
      if (ended) {
        return;
      }
      ended = true;
      clearTimeout(timer);
      resume(
        Effect.succeed({
          code,
          ms: Date.now() - started,
          ok,
          says,
          stdout: Buffer.concat(out).toString("utf-8"),
          timedOut,
        })
      );
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(false, overTime(options.seconds), null, true);
    }, options.seconds * 1000);
    child.stdout.on("data", (chunk: Buffer) => {
      if (size < limit) {
        out.push(chunk);
        size += chunk.length;
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      // Only the end of it is ever read.
      err = (err + chunk.toString("utf-8")).slice(-4000);
    });
    child.on("error", (error) => {
      finish(false, error.message);
    });
    child.on("close", (code) => {
      finish(
        code === 0,
        code === 0 ? "" : lastLine(err) || `exit code ${code}`,
        code
      );
    });
    return Effect.sync(() => {
      ended = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
    });
  });

/** What runs one host program: `execute`, or a test's stand-in. */
export type Executor = (
  command: string,
  args: readonly string[],
  options: RunOptions
) => Effect.Effect<Ran>;
