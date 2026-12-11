// `iii-effect-ui/testing`: the console tab's engine client, in memory, for a page's tests. Calls
// answer from `answer` (return the output, or throw the failure as the console would reject),
// handlers and observers are kept, and `fire` runs what observes a function, handing it what the
// call was given, as the engine does after it was called.
import type { ExtensionIii, ObserveSource } from "@iii-dev/console-ui";
import { constVoid } from "effect/Function";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { ENVELOPE_KEY, FORMAT } from "iii-effect/client";

import { consoleClient } from "./page.ts";

export const BROWSER = "console-test";

/**
 * A typed failure as a worker sends it: the envelope iii-effect puts in the rejected call's
 * message, `origin` being the function that failed. Throw it from `answer`.
 */
export const typedFailure = (origin: string, failure: unknown) =>
  new Error(
    `{${JSON.stringify(ENVELOPE_KEY)}:${FORMAT},"origin":${JSON.stringify(origin)},"failure":${JSON.stringify(failure)}}`
  );

export const fakeConsole = (
  answer: (functionId: string, payload: unknown) => unknown
) => {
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
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the handler is sent what the observed call was given, as the engine sends it.
      await handler(payload as never);
    });
    return () => {
      handlers.delete(id);
    };
  };
  const iii: ExtensionIii = {
    addConnectionStateListener: () => constVoid,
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
    /** Runs what observes `functionId`, handing each observer `payload`: what the call was given. */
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
