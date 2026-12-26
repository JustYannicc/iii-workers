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
  /** Whether iii blanked something in an answer the tool got. */
  readonly altered: boolean;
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

/** What is told of a request that was sent, and may have made its change all the same. */
const MAY_BE_MADE = new Set<Stopped>(["altered", "redirected", "too_large"]);

/** Requests of one run sent at the same time, and the most that may wait: no tool asks for so many. */
const SENT_AT_ONCE = 8;
const MOST_OPEN = 100;
/** The most characters those may hold together: three of the largest container/inside.ts passes on. */
const MOST_WAITING = 40 * 1024 * 1024;
/** The most requests stopped in one run, each kept for the result: a tool told no so often is stuck. */
const MOST_STOPPED = 1000;
const sizeOf = ({ accept, body, content_type, url }: Ask) =>
  accept.length + body.length + content_type.length + url.length;
const READS = new Set(["GET", "HEAD"]);

/** Answers the tool's requests until it ended. */
const served = (run: Run, line: Line) =>
  Effect.gen(function* serving() {
    const broken = yield* Deferred.make<never, Broken>();
    const brokeOff = new ToolNotRun({ reason: "broke_off", tool: run.tool });
    const stopped: { method: string; why: Stopped }[] = [];
    let altered = false;
    let answered = 0;
    let open = 0;
    let waiting = 0;
    let changed = false;
    // Changes on their way: whatever ends the run meanwhile, they may be made.
    let changing = 0;
    const sending = yield* Semaphore.make(SENT_AT_ONCE);
    const settle = (ask: Ask, mayBeMade: boolean) => {
      open -= 1;
      waiting -= sizeOf(ask);
      if (run.mayChange && !READS.has(ask.method)) {
        changing -= 1;
        changed ||= mayBeMade;
      }
    };
    // The place is held until the tool's side took the answer, so only so many answers wait for it.
    const answer = (ask: Ask) =>
      passOn(run, ask).pipe(
        Effect.flatMap(({ altered: isAltered, reply, stopped: why }) => {
          settle(
            ask,
            why === undefined
              ? reply.status < 400 || reply.status >= 500
              : MAY_BE_MADE.has(why)
          );
          if (why !== undefined) {
            stopped.push({ method: ask.method, why });
          } else if (reply.status < 300) {
            answered += 1;
          }
          altered ||= isAltered === true;
          return line.tell({ answer: { ...reply, id: ask.id } });
        }),
        Effect.tapError((failure) =>
          Effect.sync(() => {
            // No answer to a change is no proof that it was not made.
            settle(ask, failure._tag === "ServiceUnavailable");
          })
        ),
        (passing) => sending.withPermit(passing),
        Effect.catchCause((cause) => Deferred.failCause(broken, cause))
      );
    const requests = yield* FiberSet.make();
    const ended = Effect.gen(function* listening() {
      for (;;) {
        const said = yield* line.next;
        if (said === "gone") {
          return yield* brokeOff;
        }
        if ("done" in said) {
          // The tool did not wait for the answer to a change, so nobody knows whether it was made.
          return changing > 0 ? yield* brokeOff : said.done;
        }
        open += 1;
        waiting += sizeOf(said.ask);
        if (
          open > MOST_OPEN ||
          waiting > MOST_WAITING ||
          stopped.length >= MOST_STOPPED
        ) {
          return yield* brokeOff;
        }
        if (run.mayChange && !READS.has(said.ask.method)) {
          changing += 1;
        }
        yield* FiberSet.run(requests, answer(said.ask));
      }
    });
    const done = yield* Effect.raceFirst(ended, Deferred.await(broken)).pipe(
      // Something was changed before it broke: that is what has to be said first.
      Effect.mapError((failure) =>
        changed || changing > 0 ? brokeOff : failure
      )
    );
    return {
      ...done,
      account: run.account,
      altered,
      answered,
      stopped,
    } satisfies Ran;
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
