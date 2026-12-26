// `iii-effect-ui/testing`: the console tab's engine client, in memory, for a page's tests. Calls
// answer from `answer` (return the output, or throw the failure as the console would reject),
// handlers and observers are kept, and `fire` runs what observes a function, handing it what the
// call returned, as the engine does after it was called. Its connection is `"connected"` unless a
// test says otherwise, fired on subscribe as the browser SDK does; `connection` changes it.
import type { ExtensionIii, ObserveSource } from "@iii-dev/console-ui";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { ENVELOPE_KEY, FORMAT } from "iii-effect/client";

import { consoleClient, unobservable } from "./page.ts";

export const BROWSER = "console-test";

/** Fails the test: thrown where the page names the function, so the stack shows the line. */
const refuseUnobservable = (id: string): never => {
  throw new Error(
    `${id} says observable: false, so iii refuses a page that observes it: name it in outdatedBy, and observe an event that says what it changed`
  );
};
// Whichever a test imports first, this module or the page's state.
for (const id of unobservable.ids) {
  refuseUnobservable(id);
}
unobservable.found = refuseUnobservable;

/**
 * A typed failure as a worker sends it: the envelope iii-effect puts in the rejected call's
 * message, `origin` being the function that failed. Throw it from `answer`.
 */
export const typedFailure = (origin: string, failure: unknown) =>
  new Error(
    `{${JSON.stringify(ENVELOPE_KEY)}:${FORMAT},"origin":${JSON.stringify(origin)},"failure":${JSON.stringify(failure)}}`
  );

/** How the fake console's connection starts. */
export interface FakeConnection {
  /** What the listener is handed; `"connected"` unless given. Any value, to test decoding. */
  readonly state?: unknown;
  /** Whether a new listener is handed the state at once, as the browser SDK does; true unless given. */
  readonly firesOnSubscribe?: boolean;
}

export const fakeConsole = (
  answer: (functionId: string, payload: unknown) => unknown,
  start: FakeConnection = {}
) => {
  let state: FakeConnection["state"] =
    "state" in start ? start.state : "connected";
  const listeners = new Set<
    Parameters<ExtensionIii["addConnectionStateListener"]>[0]
  >();
  const addConnectionStateListener: ExtensionIii["addConnectionStateListener"] =
    (listener) => {
      listeners.add(listener);
      if (start.firesOnSubscribe ?? true) {
        listener(state);
      }
      return () => {
        listeners.delete(listener);
      };
    };
  const handlers = new Map<
    string,
    (payload: unknown) => void | Promise<void>
  >();
  const observers: { readonly source: string; readonly target: string }[] = [];
  const calls: { readonly functionId: string; readonly payload: unknown }[] =
    [];
  /** Each call's timeout in milliseconds, as the page asked for it; in the order of `calls`. */
  const timeouts: (number | undefined)[] = [];
  let refuseObserve = false;
  const call = async <T>(
    functionId: string,
    payload?: Record<string, unknown>,
    options?: { readonly timeoutMs?: number }
  ): Promise<T> => {
    calls.push({ functionId, payload });
    timeouts.push(options?.timeoutMs);
    // Answered a turn later, as the engine would.
    const value: unknown = await Promise.resolve(answer(functionId, payload));
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the fake answers for every T.
    return value as T;
  };
  const on: ExtensionIii["on"] = (functionId, handler) => {
    const id = `${functionId}::${BROWSER}`;
    handlers.set(id, async (payload) => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the handler is sent what the observed call returned, as the engine sends it.
      await handler(payload as never);
    });
    return () => {
      handlers.delete(id);
    };
  };
  const iii: ExtensionIii = {
    addConnectionStateListener,
    browserId: BROWSER,
    call,
    observe: (source: string | ObserveSource, target: string) => {
      if (refuseObserve) {
        throw new Error("observe refused");
      }
      const entry = {
        source: typeof source === "string" ? source : source.function_id,
        target,
      };
      observers.push(entry);
      return () => {
        observers.splice(observers.indexOf(entry), 1);
      };
    },
    on,
    // oxlint-disable-next-line typescript/no-deprecated -- ExtensionIii still declares it.
    trigger: call,
  };
  return {
    calls,
    /** Sets the connection's state and hands it to every listener, as the console does. */
    connection: (next: FakeConnection["state"]) => {
      state = next;
      for (const listener of listeners) {
        listener(next);
      }
    },
    /**
     * Runs what observes `functionId`, as the engine does after a call: each observer is handed
     * what the call returned (`output`; an event function returns its event).
     */
    fire: async (functionId: string, output?: unknown) => {
      await Promise.all(
        observers
          .filter((observer) => observer.source === functionId)
          .map(
            async (observer) => await handlers.get(observer.target)?.(output)
          )
      );
    },
    /** How many handlers are registered now. */
    handlers: () => handlers.size,
    iii,
    observers,
    timeouts,
    /** A registry whose atoms reach the engine through this console. */
    registry: () =>
      AtomRegistry.make({ initialValues: [[consoleClient, iii]] }),
    refuseObserve: () => {
      refuseObserve = true;
    },
  };
};

/**
 * The host's `importModule` in memory: `load` answers with the module of a path, or fails. A module
 * is any object here: page-from-module's type would bring the DOM into the tests of every worker.
 */
export const fakeImports = (load: (path: string) => Promise<object>) => {
  // The console types it by what its caller expects; an overload says that without a cast.
  function importModule<T>(path: string): Promise<T>;
  async function importModule(path: string): Promise<object> {
    return await load(path);
  }
  return importModule;
};
