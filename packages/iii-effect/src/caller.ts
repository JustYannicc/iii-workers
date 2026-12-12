// Who called, by the name the engine gives the caller's connection. The engine refuses a second
// connection under a name a running worker holds, so a check by name keeps out every other worker
// while that worker runs. It is not a lock against a worker that sets out to pose as another: a
// worker that is down leaves its name free, and nothing reserves the `browser:` names the console
// connects under.
import { Effect } from "effect";
import { EvlogLogger } from "evlog/effect";

import type { AnySpec } from "./contract.ts";
import { CurrentInvocation } from "./service.ts";
import { Denied } from "./wire.ts";

/** The name iii's console connects a tab under: `browser:` and a random part. */
export const CONSOLE_PREFIX = "browser:";

/** The worker that relays an MCP host's calls, a view's among them, to an app's functions. */
export const VIEW_DOOR = "mcp-apps";

/**
 * Whether the engine named a caller that `allowed` accepts. A call the engine names no caller for
 * is refused: the check fails closed. Outside any invocation (a handler run directly, as a test
 * does) there is no call to check, and it passes.
 */
export const callerIs = (allowed: (worker: string) => boolean) =>
  Effect.gen(function* checkCaller() {
    const invocation = yield* CurrentInvocation;
    if (invocation === undefined) {
      return true;
    }
    const worker = invocation.caller?.worker;
    return worker !== undefined && worker !== "" && allowed(worker);
  });

/**
 * The callers of a function only its app calls: the worker itself (under the name the engine
 * knows it by), its page in iii's console, and its views through `mcp-apps`. A page of another
 * worker connects under a `browser:` name too: the console names no page, so this cannot tell
 * them apart.
 */
export const appCaller =
  (self: string) =>
  (worker: string): boolean =>
    worker === self ||
    worker === VIEW_DOOR ||
    worker.startsWith(CONSOLE_PREFIX);

/**
 * `serve`'s check for a contract's `callers: "app"`: a caller other than the worker `self`, its
 * page and its views is refused as `Denied` before the rules are asked, and so is a call the
 * engine names no caller for. In `serve` every call is an invocation; one that somehow arrives
 * without one is refused too. Any other contract passes.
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
    const unnamed = named === undefined || named === "";
    const log = yield* EvlogLogger;
    log.set({ callers: { refused: unnamed ? "unnamed" : named } });
    return yield* new Denied({
      message: `${spec.id} refused: only ${self} itself, its page and its views call it (callers: "app"), and the engine names ${unnamed ? "no caller" : `the caller ${named}`}`,
    });
  });
  return () =>
    Effect.gen(function* checkAppCaller() {
      const invoked = (yield* CurrentInvocation) !== undefined;
      const allowed = invoked && (yield* callerIs(appCaller(self)));
      yield* allowed ? Effect.void : refuse;
    });
};
