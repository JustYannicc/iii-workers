// A container for one command, and the line to the program inside it. It has no network, no folder
// of this machine and no privilege; everything a tool sends or gets goes over this line.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

import { Context, Deferred, Effect, Layer, Option, Queue } from "effect";
import type { Scope } from "effect";

import { lineOf, readSaid } from "./frames.ts";
import type { Said, Told } from "./frames.ts";
import { Host } from "./host.ts";

export interface Line {
  /** What the program inside says next; "gone" once it ended. */
  readonly next: Effect.Effect<Said | "gone">;
  /** Says it, and is done once the program inside took it or ended: what it leaves unread waits here. */
  readonly tell: (told: Told) => Effect.Effect<void>;
}

export class Boxes extends Context.Service<
  Boxes,
  {
    /** One container, gone when the scope ends. It ends by itself after `seconds`. */
    readonly open: (seconds: number) => Effect.Effect<Line, never, Scope.Scope>;
    /** Whether this machine can open one: the program is there, and the image. */
    readonly ready: Effect.Effect<boolean>;
  }
>()("command-line/Boxes") {}

/** The longest line read: a request of the most bytes container/inside.ts passes on, and to spare. */
const LONGEST_LINE = 16 * 1024 * 1024;

/** The line to one program, started here and ended with the scope. */
export const lineTo = (
  command: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env
) =>
  Effect.acquireRelease(
    Effect.gen(function* started() {
      const said = yield* Queue.unbounded<Said | "gone">();
      const gone = yield* Deferred.make<true>();
      return yield* Effect.sync(() => {
        const child = spawn(command, [...args], {
          env,
          stdio: ["pipe", "pipe", "ignore"],
        });
        const ended = () => {
          Queue.offerUnsafe(said, "gone");
          Deferred.doneUnsafe(gone, Effect.succeed(true));
        };
        child.once("error", ended);
        child.once("close", ended);
        // Written to after it ended.
        child.stdin.on("error", ended);
        let unended = 0;
        child.stdout.on("data", (part: Buffer) => {
          const end = part.lastIndexOf("\n");
          unended = end === -1 ? unended + part.length : part.length - end;
          if (unended > LONGEST_LINE) {
            child.kill("SIGKILL");
            // A container program may leave the other end to a process of its own, which writes on.
            child.stdout.destroy();
          }
        });
        const lines = createInterface({ input: child.stdout });
        lines.on("line", (line) => {
          const read = readSaid(line);
          if (Option.isSome(read)) {
            Queue.offerUnsafe(said, read.value);
          }
        });
        return { child, gone, lines, said };
      });
    }),
    // The program inside ends when its input does, and its container with it.
    ({ child, gone, lines }) =>
      Effect.sync(() => {
        // Nobody listens any more: what it still says is read past, not kept.
        lines.close();
        child.stdout.resume();
        child.stdin.end();
      }).pipe(
        Effect.andThen(Deferred.await(gone)),
        Effect.timeoutOrElse({
          duration: "5 seconds",
          orElse: () => Effect.sync(() => child.kill("SIGKILL")),
        })
      )
  ).pipe(
    Effect.map(({ child, said }): Line => ({
      next: Queue.take(said),
      tell: (told) =>
        Effect.callback((resume: (taken: Effect.Effect<void>) => void) => {
          // Called with an error too, when it ended before: `next` says "gone" then.
          child.stdin.write(`${lineOf(told)}\n`, () => {
            resume(Effect.void);
          });
        }),
    }))
  );

/** How one program of the host ended, its output unread. */
const succeeds = (command: string, args: readonly string[]) =>
  Effect.callback<boolean>((resume) => {
    const child = spawn(command, [...args], { stdio: "ignore" });
    child.once("error", () => {
      resume(Effect.succeed(false));
    });
    child.once("close", (code) => {
      resume(Effect.succeed(code === 0));
    });
    return Effect.sync(() => child.kill("SIGKILL"));
  });

export const runArgv = (name: string, image: string, seconds: number) => [
  "run",
  "--interactive",
  "--rm",
  "--init",
  "--pull=never",
  "--name",
  name,
  // What it prints is requests and answers: podman would copy it into the host's log.
  "--log-driver=none",
  "--network=none",
  "--cap-drop",
  "all",
  "--security-opt",
  "no-new-privileges",
  "--http-proxy=false",
  "--read-only",
  "--tmpfs",
  "/work:rw,mode=1777,size=256m",
  "--tmpfs",
  "/tmp:rw,mode=1777,size=256m",
  "--memory",
  "1g",
  "--pids-limit",
  "256",
  "--timeout",
  String(seconds),
  image,
];

export const boxesLive = Layer.effect(
  Boxes,
  Effect.gen(function* podmanBoxes() {
    const { containerCommand, image } = yield* Host;
    return {
      open: (seconds: number) =>
        Effect.gen(function* opened() {
          const name = `command-line-${randomUUID()}`;
          // Added first, so it runs last: nothing is left of a container that did not end.
          yield* Effect.addFinalizer(() =>
            succeeds(containerCommand, [
              "rm",
              "--force",
              "--ignore",
              "--time",
              "0",
              name,
            ]).pipe(
              Effect.timeout("20 seconds"),
              Effect.catch(() =>
                Effect.logWarning("a tool's container could not be removed")
              )
            )
          );
          return yield* lineTo(
            containerCommand,
            runArgv(name, image, seconds + 30)
          );
        }),
      ready: succeeds(containerCommand, ["image", "exists", image]).pipe(
        Effect.timeoutOrElse({
          duration: "10 seconds",
          orElse: () => Effect.succeed(false),
        })
      ),
    };
  })
);
