// Who called. The engine sends the caller's name and its connection with every call. A caller is
// recognised by its connection, not only by its name: the engine is asked which worker, in which
// namespace, that connection is (caller-directory.ts), once per connection. The console's pages
// connect under a `browser:` name each, which says that a page called and not whose.
import { Effect, Option } from "effect";
import { EvlogLogger } from "evlog/effect";

import { CONSOLE_PREFIX } from "./caller-directory.ts";
import type { Recognition } from "./caller-directory.ts";
import type { AnySpec } from "./contract.ts";
import { CurrentInvocation } from "./service.ts";
import { Denied } from "./wire.ts";

/**
 * The caller's name as the engine gives it (`undefined` when it gives none), and what the engine
 * says of its connection. For a handler to which the caller is a side matter, or that says
 * `unanswered`, the engine not saying who called, in a way of its own. Any other handler reads
 * `callerName`.
 */
export const knownCaller = Effect.gen(function* know() {
  const invocation = yield* CurrentInvocation;
  const name = invocation?.caller?.worker;
  if (name === undefined || name === "") {
    return { name: undefined, recognition: "unidentified" as const };
  }
  const recognition: Recognition =
    invocation?.recognised === undefined
      ? "unidentified"
      : yield* invocation.recognised;
  if (recognition !== "recognised") {
    const log = yield* Effect.serviceOption(EvlogLogger);
    if (Option.isSome(log)) {
      log.value.set({
        callers:
          recognition === "console"
            ? { page: recognition }
            : { unrecognised: recognition },
      });
    }
  }
  return { name, recognition };
});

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
  const refuse = Effect.gen(function* refuseCaller() {
    const named = (yield* CurrentInvocation)?.caller?.worker;
    const known = yield* callerName;
    const unnamed = named === undefined || named === "";
    const log = yield* EvlogLogger;
    log.set({ callers: { refused: unnamed ? "unnamed" : named } });
    const who = unnamed
      ? "no caller"
      : `the caller ${named}${known === undefined ? ", whose connection it does not know as that worker here" : ""}`;
    return yield* new Denied({
      message: `${spec.id} refused: only ${self} itself and its page in iii's console call it (callers: "app"), and the engine names ${who}`,
    });
  });
  return () =>
    Effect.gen(function* checkAppCaller() {
      const { name, recognition } = yield* saidCaller;
      const allowed =
        recognition === "console" ||
        (recognition === "recognised" && appCaller(self)(name));
      yield* allowed ? Effect.void : refuse;
    });
};
