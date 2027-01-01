// What a service worker calls its service's own tools with (`connect/tools`): each tool with what
// doing it twice means, one call that goes through connect::call-tool, and the rule that a function
// can be run again without doing anything twice. A service may ask the person in the middle of a
// function; the function then runs once more from its start. So a tool that must happen once comes
// last in it and alone: anything else is a fault of the worker, and dies before it is sent.
import { Context, Effect, Exit, Option, Schema } from "effect";
import type { Cause } from "effect";
import * as CauseOf from "effect/Cause";
import { constUndefined } from "effect/Function";
import { call, CurrentInvocation, EvlogLogger } from "iii-effect";
import { payloadsOffTraces } from "iii-effect/payloads-off";

import { callTool, UnknownService } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import {
  noClearAnswer,
  notAsked,
  readFailed,
  unavailable,
  unexpectedAnswer,
} from "./failures.ts";
import { whyUntaken } from "./left-open.ts";
import { say } from "./said.ts";
import type { ServiceUnavailable } from "./service-contract.ts";

/**
 * What doing a tool again means. `reads`: it changes nothing. `repeatable`: a second time changes
 * nothing more, such as setting a label. `once`: a second time does it twice, such as sending.
 */
export type Mark = "reads" | "repeatable" | "once";

/**
 * Longer than connect takes, which may first wait for the caller's name (iii-effect's CallerWait) and
 * then has CALL_DEADLINE: its own word of what was done has to arrive. Shorter than whoever called
 * the worker waits: 30 s.
 */
export const KIT_WAITS = "27 seconds";

const PAYLOADS_ON =
  'connect::call-tool refused before sending: this worker keeps function payloads in traces, which would copy what the person wrote and reads into them. Make import "iii-effect/private"; the first line of its src/index.ts.';

/**
 * A fault of the worker: said in its own log, in words of the kit's alone, and then a defect. What a
 * caller gets of a defect is redacted where a worker keeps payloads out of traces, as all here do.
 */
const atFault = (why: string) =>
  Effect.logError(why).pipe(Effect.andThen(Effect.die(new Error(why))));

/** What one run, an invocation as a rule, has under way and behind it. */
interface Running {
  /** A call that changes something went out. */
  changed: boolean;
  /** Each run may ask for one fresh read before making changes. */
  fresh: "none" | "reading" | "done";
  /** Calls whose answer is not in. */
  going: number;
  /** What a timer or an event runs: no call of a person's or an agent's waits for it. */
  readonly unattended: boolean;
  /** A `once` tool went out, and nothing says that it was not done. */
  spent: boolean;
}

/** The run a step of a workflow is, in place of an invocation. */
const OwnRun = Context.Reference<object | undefined>("connect/OwnRun", {
  defaultValue: constUndefined,
});

/**
 * Makes one step of a durable workflow a run of its own for the tools it calls. A workflow goes on
 * long after the invocation that began it, on a timer's or another invocation's fiber, so what its
 * steps did is not that invocation's. What keeps it from doing a thing twice over several steps is
 * its own journal, which has to say before a `once` tool goes out that it may have. Never for a
 * function: there it would only hide a second send.
 */
export const asRun = <A, E, R>(
  step: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => Effect.provideService(step, OwnRun, {}));

const runs = new WeakMap<object, Running>();

const running = Effect.gen(function* running() {
  const own = yield* OwnRun;
  const invocation = yield* CurrentInvocation;
  const run = own ?? invocation;
  if (run === undefined) {
    return yield* atFault(
      "a tool is called only inside a function's invocation, or a workflow's step made a run of its own (asRun), which holds it to once"
    );
  }
  const found: Running = runs.get(run) ?? {
    changed: false,
    fresh: "none",
    going: 0,
    spent: false,
    unattended: own !== undefined || invocation?.observer !== undefined,
  };
  runs.set(run, found);
  return found;
});

/** Why a call may not start now, if it may not. */
const whyNotNow = (
  mark: Mark,
  fresh: boolean,
  { changed, fresh: look, going, spent }: Running
) => {
  if (spent) {
    return "a once tool went out before it in this invocation: that call comes last";
  }
  if (fresh && (look !== "none" || mark !== "reads")) {
    return "only one read in this invocation can be fresh";
  }
  if (mark !== "reads" && look === "reading") {
    return "the fresh read must finish before a change";
  }
  if (fresh && changed) {
    // Asked about after a change, it would be asked about again before every later step.
    return "it has to be fresh, and something was changed before it in this invocation: such a look comes first";
  }
  return mark === "once" && going > 0
    ? "it is a once tool, and another call is still under way in this invocation"
    : undefined;
};

/** Whether a call that ended this way left nothing done: only a failure that says so. */
const leftNothing = (
  cause: Cause.Cause<{ readonly _tag: string; readonly may_have_run?: true }>
): boolean =>
  Option.match(CauseOf.findErrorOption(cause), {
    onNone: () => false,
    onSome: ({ may_have_run }) => may_have_run !== true,
  });

/** What is asked of connect::call-tool, put together field by field. */
type AskedOf = {
  -readonly [
    K in keyof typeof callTool.input.Type
  ]: (typeof callTool.input.Type)[K];
};

/** One call of a tool. */
export interface ToolInput extends Pick<
  typeof callTool.input.Type,
  "arguments"
> {
  readonly account?: string | undefined;
  /**
   * What it says has to be so now: a look the function acts on, such as whether a draft is still the
   * one a person approved. Where the service asks the person in the middle of a function, a read's
   * answer is otherwise kept for the run that goes on after that. It comes before anything the function
   * changes, and one of them is enough: each doubles how often the person may be asked.
   */
  readonly fresh?: true | undefined;
}

const listed = (names: readonly string[]) => names.toSorted().join(", ");

/** The tools a service's worker calls, each marked; the same names as its api.tools lists. */
export const defineTools = <const Name extends string>(
  service: Service,
  marks: Readonly<Record<Name, Mark>>
) => {
  const names = service.api.tools?.names ?? [];
  if (listed(names) !== listed(Object.keys(marks))) {
    throw new Error(
      `${service.id}: api.tools.names and the tools marked here differ`
    );
  }
  return {
    /**
     * Calls one tool as an account and reads its answer's data by `answer`. Its failures say whether
     * anything can have been done, an answer that cannot be read included: the tool has run by then.
     */
    callTool: Effect.fn(`${service.id}.tool`)(function* callOne<
      A extends object,
    >(tool: Name, input: ToolInput, answer: Schema.Codec<A, unknown>) {
      if (!payloadsOffTraces()) {
        return yield* atFault(PAYLOADS_ON);
      }
      const log = yield* EvlogLogger;
      log.set({ [service.id]: { tool } });
      const mark = marks[tool];
      const state = yield* running;
      const { account, arguments: given, fresh } = input;
      const asked: AskedOf = { arguments: given, service: service.id, tool };
      if (mark === "reads") {
        asked.reads = true;
      }
      if (fresh === true) {
        asked.fresh = true;
      }
      if (state.unattended) {
        asked.unattended = true;
      }
      if (account !== undefined) {
        asked.account = account;
      }
      const sent = call(callTool, asked, { timeout: KIT_WAITS }).pipe(
        Effect.catchTags({
          CallFailed: (failure) => {
            const untaken = whyUntaken(failure, callTool);
            return Effect.fail(
              untaken === undefined
                ? noClearAnswer(service.id, say("kit.connect-silent"))
                : unavailable(service.id, untaken)
            );
          },
          NotOwner: Effect.die,
          RequestRefused: Effect.die,
          UnknownService: Effect.die,
        }),
        Effect.flatMap(({ structured }) =>
          Schema.decodeUnknownEffect(answer)(structured).pipe(
            // The decode's message quotes the answer, so only the fact is said.
            Effect.mapError(() => {
              const unread = say("kit.not-expected");
              return mark === "reads"
                ? unexpectedAnswer(service.name, unread)
                : noClearAnswer(
                    service.id,
                    say("tools.unclear", { kind: unread })
                  );
            })
          )
        ),
        Effect.mapError((failure) =>
          mark === "reads" ? readFailed(failure) : failure
        )
      );
      return yield* Effect.acquireUseRelease(
        Effect.suspend(() => {
          const why = whyNotNow(mark, fresh === true, state);
          if (why !== undefined) {
            return atFault(`${service.id}: ${tool} was not sent: ${why}`);
          }
          state.going += 1;
          if (fresh === true) {
            state.fresh = "reading";
          }
          state.changed ||= mark !== "reads";
          state.spent ||= mark === "once";
          return Effect.void;
        }),
        () => sent,
        (_, exit) =>
          Effect.sync(() => {
            state.going -= 1;
            if (fresh === true) {
              state.fresh = "done";
            }
            if (
              mark === "once" &&
              Exit.isFailure(exit) &&
              leftNothing(exit.cause)
            ) {
              state.spent = false;
            }
          })
      );
    }),
    marks,
    service,
  };
};

/** The tools of one service, as `defineTools` gives them. */
export interface Tools {
  readonly marks: Readonly<Record<string, Mark>>;
  readonly service: Service;
}

/**
 * Whether a function that has both ways goes through the service's tools or its API: the API, unless
 * `onItsWay` found that the account's agents use the tools.
 */
export const Route = Context.Reference<"api" | "tools">("connect/Route", {
  defaultValue: () => "api",
});

/**
 * Runs `effect` on the way the agents of this account go, as connect says it now. Asked once around
 * all that has to go one way: a look at a thing and its send, and what a person is told of it. While
 * connect does not say, nothing is asked of the service and this fails as a request connect never took
 * (`wasNotAsked`), so whoever tries again finds the way anew. Once the tools are chosen, what runs
 * inside stays on them.
 *
 * Also for what a timer runs, outside any call of an agent's, such as a mail sent later: whoever
 * planned it may have been one. No answer here may turn a mail that may have gone out into a second
 * send: that is for the caller's own record to hold, on both ways.
 */
export const onItsWay =
  <E extends { readonly _tag: string }, R>(
    service: {
      readonly find: (
        account?: string
      ) => Effect.Effect<
        { readonly agents_use?: "tools" | "unknown" | undefined },
        E,
        R
      >;
      readonly id: string;
    },
    account: string | undefined
  ) =>
  <A, F, S>(
    effect: Effect.Effect<A, F, S>
  ): Effect.Effect<A, E | F | ServiceUnavailable, R | S> =>
    Effect.gen(function* chooseWay() {
      if ((yield* Route) === "tools") {
        return yield* effect;
      }
      const { agents_use: use = "api" } = yield* service.find(account).pipe(
        // Connect not knowing the service yet, as right after it restarted, is a defect of the kit's.
        Effect.catchDefect((defect) =>
          defect instanceof UnknownService
            ? Effect.fail(notAsked(service.id))
            : Effect.die(defect)
        ),
        // Whatever kept connect from answering, nothing was asked of the service.
        Effect.mapError((failure) =>
          failure._tag === "ServiceUnavailable" ? notAsked(service.id) : failure
        )
      );
      return use === "unknown"
        ? yield* notAsked(service.id)
        : yield* Effect.provideService(effect, Route, use);
    });

/**
 * One of a function's two ways, chosen before anything is asked and never changed: a refusal of the
 * tools is the function's, and does not lead to the API.
 */
export const byRoute = <A, E, R, B, E2, R2>(ways: {
  readonly api: () => Effect.Effect<A, E, R>;
  readonly tools: () => Effect.Effect<B, E2, R2>;
}): Effect.Effect<A | B, E | E2, R | R2> =>
  Route.pipe(
    Effect.flatMap((route): Effect.Effect<A | B, E | E2, R | R2> =>
      route === "tools" ? ways.tools() : ways.api()
    )
  );
