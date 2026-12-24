// One command of one tool, from the account it runs as to what it printed.
import { getAccount } from "connect/contracts";
import { AccountNotFound } from "connect/service-contract";
import { Context, Deferred, Effect, FiberSet, Layer, Semaphore } from "effect";
import { call, EvlogLogger } from "iii-effect";

import { Boxes } from "./box.ts";
import type { Line } from "./box.ts";
import { ToolNotRun } from "./contracts.ts";
import type { ToolName } from "./contracts.ts";
import { connectSilent, passOn } from "./door.ts";
import type { Broken, Run, Stopped } from "./door.ts";
import type { Ask, Done } from "./frames.ts";
import { Host } from "./host.ts";
import { settings } from "./settings.ts";
import { TOOLS } from "./tools.ts";

export interface Ran extends Done {
  readonly account: string;
  /** Requests the service answered with a yes. */
  readonly answered: number;
  readonly stopped: readonly {
    readonly method: string;
    readonly why: Stopped;
  }[];
}

/** How many tools have a container at once. */
export class Slots extends Context.Service<Slots, Semaphore.Semaphore>()(
  "command-line/Slots"
) {}
export const slotsLive = Layer.effect(
  Slots,
  Host.use(({ atOnce }) => Semaphore.make(atOnce))
);

/** The account a run is for, held to its name from here on, whatever becomes the default. */
const accountFor = (tool: ToolName, account: string | undefined) => {
  const { service, serviceName } = TOOLS[tool];
  return call(
    getAccount,
    account === undefined ? { service } : { account, service }
  ).pipe(
    Effect.map((found) => found.account),
    Effect.catchTags({
      CallFailed: () => Effect.fail(connectSilent(serviceName)),
      // The other failure of this name is for a sign-in a worker keeps itself, which none of these
      // services has.
      AccountNotFound: (failure) =>
        Effect.fail(
          failure instanceof AccountNotFound
            ? failure
            : new ToolNotRun({ reason: "not_set_up", tool })
        ),
      UnknownService: () =>
        Effect.fail(new ToolNotRun({ reason: "not_set_up", tool })),
    })
  );
};

/** Answers the tool's requests until it ended. */
const served = (run: Run, line: Line) =>
  Effect.gen(function* serving() {
    const broken = yield* Deferred.make<never, Broken>();
    const stopped: { method: string; why: Stopped }[] = [];
    let answered = 0;
    const answer = (ask: Ask) =>
      passOn(run, ask).pipe(
        Effect.flatMap((passed) => {
          if (passed.stopped !== undefined) {
            stopped.push({ method: ask.method, why: passed.stopped });
          } else if (passed.reply.status < 300) {
            answered += 1;
          }
          return line.tell({ answer: { ...passed.reply, id: ask.id } });
        }),
        Effect.catchCause((cause) => Deferred.failCause(broken, cause))
      );
    const requests = yield* FiberSet.make();
    const ended = Effect.gen(function* listening() {
      for (;;) {
        const said = yield* line.next;
        if (said === "gone") {
          return yield* new ToolNotRun({ reason: "broke_off", tool: run.tool });
        }
        if ("done" in said) {
          return said.done;
        }
        yield* FiberSet.run(requests, answer(said.ask));
      }
    });
    const done = yield* Effect.raceFirst(ended, Deferred.await(broken));
    return { ...done, account: run.account, answered, stopped } satisfies Ran;
  });

/** Runs one command. `mayChange` only once a person approved exactly this command. */
export const runTool = Effect.fn("command-line.run")(function* runTool(given: {
  readonly account?: string | undefined;
  readonly args: readonly string[];
  readonly mayChange: boolean;
  readonly tool: ToolName;
}) {
  const log = yield* EvlogLogger;
  const { mayChange, tool } = given;
  const { before, commands, env, files } = TOOLS[tool];
  const [command = ""] = given.args;
  if (command.startsWith("-") || commands?.includes(command) === false) {
    return yield* new ToolNotRun({ reason: "not_offered", tool });
  }
  const { longest_run_seconds, output_kilobytes } = yield* settings.get;
  const boxes = yield* Boxes;
  log.set({ tool: { changes: mayChange, name: tool } });
  const account = yield* accountFor(tool, given.account);
  log.set({ tool: { account } });
  if (!(yield* boxes.ready)) {
    return yield* new ToolNotRun({ reason: "not_set_up", tool });
  }
  const slots = yield* Slots;
  const ran = yield* Effect.scoped(
    Effect.gen(function* inBox() {
      const line = yield* boxes.open(longest_run_seconds);
      yield* line.tell({
        start: {
          args: [...before, ...given.args],
          env,
          files,
          most: output_kilobytes * 1024,
          program: tool,
        },
      });
      return yield* served({ account, mayChange, tool }, line);
    })
  ).pipe(
    Effect.timeoutOrElse({
      duration: `${longest_run_seconds} seconds`,
      orElse: () => Effect.fail(new ToolNotRun({ reason: "too_long", tool })),
    }),
    (running) => slots.withPermit(running)
  );
  // What it was asked and what it printed are the person's: only counts are kept.
  log.set({
    tool: {
      answered: ran.answered,
      exit_code: ran.code,
      stopped: ran.stopped.length,
    },
  });
  return ran;
});
