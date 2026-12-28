// Who called. The engine sends the caller's name and its connection with every call. A caller is
// recognised by its connection, not only by its name: the engine is asked which worker, in which
// namespace, that connection is (caller-directory.ts), once per connection. The console's pages
// connect under a `browser:` name each, which says that a page called and not whose.
import { Context, Duration, Effect, Option, Schedule } from "effect";
import { EvlogLogger } from "evlog/effect";

import { CONSOLE_PREFIX } from "./caller-directory.ts";
import type { Caller, Recognition } from "./caller-directory.ts";
import { isCallerBound } from "./contract.ts";
import type { AnySpec } from "./contract.ts";
import { CurrentInvocation } from "./service.ts";
import type { Invocation } from "./service.ts";
import { CallerUnanswered, Denied } from "./wire.ts";

const NOBODY: Caller = { name: undefined, recognition: "unidentified" };

/** What the wait before a handler ended with, for a contract whose handler answers for itself. */
const settledFor = new WeakMap<Invocation, Caller>();

const asked = Effect.gen(function* askCaller() {
  const invocation = yield* CurrentInvocation;
  const settled =
    invocation === undefined ? undefined : settledFor.get(invocation);
  if (settled !== undefined) {
    return settled;
  }
  const name = invocation?.caller?.worker;
  if (name === undefined || name === "") {
    return yield* invocation?.unnamed ?? Effect.succeed(NOBODY);
  }
  const recognition: Recognition =
    invocation?.recognised === undefined
      ? "unidentified"
      : yield* invocation.recognised;
  return { name, recognition } satisfies Caller;
});

/** Says on the wide event why a caller is not recognised, or that it is a console's page. */
const noted = Effect.fnUntraced(function* note({ name, recognition }: Caller) {
  if (
    recognition === "recognised" ||
    (name === undefined && recognition === "unidentified")
  ) {
    return;
  }
  const log = yield* Effect.serviceOption(EvlogLogger);
  if (Option.isSome(log)) {
    log.value.set({
      callers:
        recognition === "console"
          ? { page: recognition }
          : { unrecognised: recognition },
    });
  }
});

/**
 * The caller's name as the engine has it (`undefined` when it has none), and what the engine
 * says of its connection. For a handler to which the caller is a side matter, or that says
 * `unanswered`, the engine not saying who called, in a way of its own. Any other handler reads
 * `callerName`.
 */
export const knownCaller = asked.pipe(Effect.tap(noted));

/**
 * How long a call waits for the engine to say who made it, however often it is asked: it is slowest
 * right after a start, when every connection is new. Less than most callers wait for an answer, so
 * they learn that nothing was done. None in the test layer, where the answer does not change.
 */
export const CallerWait = Context.Reference<Duration.Duration>(
  "iii-effect/CallerWait",
  { defaultValue: () => Duration.seconds(8) }
);
/**
 * The most of it for a call that came without a name. A worker has its name a moment after it
 * connects; a page of the console is on no list, and its next call comes with one.
 */
const NAMED_WITHIN = Duration.seconds(3);
const ASKED_AGAIN_AFTER = Duration.millis(500);

/**
 * `knownCaller`, asked again while the engine does not say, for as long as `CallerWait`. An answer
 * is remembered for the connection, so whatever asks after it gets the same at once.
 */
export const settledCaller = Effect.gen(function* settle() {
  const invocation = yield* CurrentInvocation;
  if (invocation !== undefined && settledFor.has(invocation)) {
    // The wait is over for this call, and its answer does not change.
    return yield* asked;
  }
  const given = invocation?.caller?.worker;
  const name = given === "" ? undefined : given;
  const wait = yield* CallerWait;
  const most = name === undefined ? Duration.min(wait, NAMED_WITHIN) : wait;
  if (Duration.isZero(most)) {
    return yield* asked;
  }
  return yield* asked.pipe(
    Effect.repeat({
      schedule: Schedule.spaced(ASKED_AGAIN_AFTER),
      until: ({ recognition }) => recognition !== "unanswered",
    }),
    Effect.timeoutOption(most),
    Effect.map(
      Option.getOrElse((): Caller => ({ name, recognition: "unanswered" }))
    )
  );
}).pipe(Effect.tap(noted));

/** `settledCaller`, failing as `CallerUnanswered` when the engine still does not say. */
export const sureCaller = (spec: AnySpec) =>
  settledCaller.pipe(
    Effect.filterOrFail(
      ({ recognition }) => recognition !== "unanswered",
      () =>
        new CallerUnanswered({
          message: `the engine did not say who called ${spec.id}, so nothing was done; try again`,
        })
    )
  );

/**
 * `serve`'s wait for a contract whose function acts on its caller, or says why it does not
 * (`callerBound`): the handler starts only once the engine has said who called. Without an answer
 * the call fails as `CallerUnanswered`, and nothing was done; or the handler starts and says so
 * itself, where its contract has `answersUnnamed`. That handler gets what this wait ended with and
 * never asks again: it would wait a second time, and could act after its caller has given up.
 */
export const callerFirst = (
  spec: AnySpec
): Effect.Effect<void, CallerUnanswered> => {
  if (spec.answersUnnamed === true) {
    return Effect.gen(function* settleOnce() {
      const caller = yield* settledCaller;
      const invocation = yield* CurrentInvocation;
      if (invocation !== undefined) {
        settledFor.set(invocation, caller);
      }
    });
  }
  return isCallerBound(spec) || spec.callerBound !== undefined
    ? sureCaller(spec).pipe(Effect.asVoid)
    : Effect.void;
};

/** `knownCaller`, failing the call while the engine does not say who called. */
const saidCaller = knownCaller.pipe(
  Effect.tap(({ recognition }) =>
    recognition === "unanswered"
      ? Effect.die(new Error("The engine did not say who called. Try again."))
      : Effect.void
  )
);

/**
 * The name of the worker that called, when its connection is that worker in this worker's
 * namespace, as the engine has it. `undefined` outside any invocation, for a call the engine names
 * no caller for and for a connection that is another worker. While the engine does not say who
 * called, the call fails, and its caller gets a `CallFailed` it may try again: a refusal could be
 * taken as final. A handler that decides by its caller reads this, never `caller.worker`, which is
 * for logs. When a named caller is not recognised, the wide event says why
 * (`callers.unrecognised`), or that it is a page of the namespace the worker takes pages from
 * (`callers.page`), which is not named here either.
 */
export const callerName = saidCaller.pipe(
  Effect.map(({ name, recognition }) =>
    recognition === "recognised" ? name : undefined
  )
);

/**
 * The connection the engine says the call came from, for a handler that asks the engine itself
 * which worker holds it. `undefined`, so nobody, outside any invocation, when the engine names
 * none, and for a call through an observer: the engine names the host's connection there, while
 * whoever placed the observer chose the function. Never read from the payload.
 */
export const callerConnection = CurrentInvocation.pipe(
  Effect.map((invocation) =>
    invocation?.observer === undefined && invocation?.connection !== ""
      ? invocation?.connection
      : undefined
  )
);

/**
 * Whether `callerName` names a caller that `allowed` accepts. A caller it does not name is refused:
 * the check fails closed, and the call fails while the engine does not say who called. Outside any invocation (a handler run directly, as a test does) there is
 * no call to check, and it passes.
 */
export const callerIs = (allowed: (worker: string) => boolean) =>
  Effect.gen(function* checkCaller() {
    if ((yield* CurrentInvocation) === undefined) {
      return true;
    }
    const worker = yield* callerName;
    return worker !== undefined && allowed(worker);
  });

/**
 * The callers of a function only its app calls: the worker itself (under the name the engine
 * knows it by) and its page in iii's console. Never `mcp-apps`: everything that comes through
 * that door is an agent's call, a view's among them, since an MCP host forwards both alike. A
 * page of another worker connects under a `browser:` name too: the console names no page, so
 * this cannot tell them apart.
 */
export const appCaller =
  (self: string) =>
  (worker: string): boolean =>
    worker === self || worker.startsWith(CONSOLE_PREFIX);

/**
 * `serve`'s check for a contract's `callers: "app"`: a caller other than the worker `self` and its
 * page is refused as `Denied` before the rules are asked, and so is a call the
 * engine names no caller for. In `serve` every call is an invocation; one that somehow arrives
 * without one is refused too. Any other contract passes. This check alone lets in a page of the
 * namespace the worker takes pages from (`layer({ pagesFrom })`).
 */
export const appOnlyGuard = (
  spec: AnySpec,
  self: string
): (() => Effect.Effect<void, Denied, EvlogLogger>) => {
  if (spec.callers !== "app") {
    return () => Effect.void;
  }
  const refuse = Effect.fnUntraced(function* refuseCaller({
    name,
    recognition,
  }: Caller) {
    const log = yield* EvlogLogger;
    log.set({ callers: { refused: name ?? "unnamed" } });
    const who =
      name === undefined
        ? "no caller"
        : `the caller ${name}${recognition === "recognised" ? "" : ", whose connection it does not know as that worker here"}`;
    return yield* new Denied({
      message: `${spec.id} refused: only ${self} itself and its page in iii's console call it (callers: "app"), and the engine names ${who}`,
    });
  });
  return () =>
    Effect.gen(function* checkAppCaller() {
      const caller = yield* saidCaller;
      const allowed =
        caller.recognition === "console" ||
        (caller.recognition === "recognised" &&
          caller.name !== undefined &&
          appCaller(self)(caller.name));
      yield* allowed ? Effect.void : refuse(caller);
    });
};
