// A page in iii's console reaches the engine through the console tab's client, `host.iii`. This
// layer makes that client iii-effect's IIIWorker, so a page calls its worker's functions with
// `call(contract, input)` and observes them with `observe`, exactly as another worker does.
import type { ExtensionIii } from "@iii-dev/console-ui";
import { errorCode, errorMessage } from "@iii-dev/console-ui/format";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { ENVELOPE_START, IIIWorker, isRecord } from "iii-effect/client";
import type {
  Handler,
  ObserveOptions,
  ObserveSource,
  Request,
} from "iii-effect/client";
import { CallFailed, ObserveFailed } from "iii-effect/contract";

import { memoryOf } from "./remembered.ts";
import type { Memory } from "./remembered.ts";

/**
 * What the console's client rejected with, in words. A typed failure travels as JSON in the message
 * (iii-effect's envelope), which `call` reads: it is handed on whole, since iii's errorMessage takes
 * JSON apart and keeps its sentence alone, and which failure it was would be lost.
 */
const messageOf = (error: unknown): string =>
  isRecord(error) &&
  Predicate.isString(error.message) &&
  error.message.startsWith(ENVELOPE_START)
    ? error.message
    : errorMessage(error);

/** A failure the console's client rejected with, as the CallFailed `call` expects. */
const callFailed = (functionId: string, error: unknown) =>
  new CallFailed({
    code: errorCode(error) ?? "invocation_failed",
    functionId,
    message: messageOf(error),
  });

/**
 * Waits for the console's answer to a call it was handed. Defined apart from `send`, so the
 * closure that waits holds the answer and the function's id, and nothing of what was sent.
 */
const answerOf = (functionId: string, answer: Promise<unknown>) =>
  Effect.tryPromise({
    catch: (error) => callFailed(functionId, error),
    try: async () => await answer,
  });

/** `answer`, telling `memory` when the call ended, whether or not anything still waits for it. */
const settles = async (
  memory: Memory,
  functionId: string,
  answer: Promise<unknown>
) => {
  try {
    const value = await answer;
    memory.ended(functionId, true);
    return value;
  } catch (error) {
    memory.ended(functionId, false);
    throw error;
  }
};

/**
 * Hands a call to the console's client now, synchronously, and keeps nothing of its payload while
 * the answer is outstanding: the client may hold a call for as long as its connection is down,
 * long after the page that made it is gone, and a payload can carry a pasted key.
 */
const send = (
  iii: ExtensionIii,
  { functionId, namespace, payload, timeout }: Request
): Effect.Effect<unknown, CallFailed> => {
  if (!(payload === undefined || isRecord(payload))) {
    return Effect.fail(
      new CallFailed({
        code: "invalid_input",
        functionId,
        message: `${functionId} takes an object; the console sends only objects`,
      })
    );
  }
  const memory = memoryOf(iii);
  // What it may change is outdated from here on, also for a page that closes before it ends.
  memory.changed(functionId);
  try {
    return answerOf(
      functionId,
      settles(
        memory,
        functionId,
        iii.call(functionId, payload, {
          ...(namespace === undefined ? {} : { namespace }),
          ...(timeout === undefined
            ? {}
            : { timeoutMs: Duration.toMillis(timeout) }),
        })
      )
    );
  } catch (error) {
    return Effect.fail(callFailed(functionId, error));
  }
};

/** An observer of the tab's for as long as the scope lives. */
const observer = (
  iii: ExtensionIii,
  source: ObserveSource,
  target: string,
  options: ObserveOptions
) =>
  Effect.acquireRelease(
    Effect.try({
      catch: (error) =>
        new ObserveFailed({
          code: errorCode(error) ?? "observe_failed",
          message: errorMessage(error),
        }),
      try: () =>
        iii.observe(
          source,
          target.endsWith(`::${iii.browserId}`)
            ? target
            : `${target}::${iii.browserId}`,
          options
        ),
    }),
    (dispose) => Effect.sync(dispose)
  ).pipe(Effect.asVoid);

/**
 * The console tab's client as an IIIWorker. Functions a page registers are the tab's own
 * (`<id>::<browserId>`, gone with the tab), and an observer whose target is one of them is pointed
 * at that full id, so `register` and `observe` pair up as they do in a worker.
 */
export const consoleWorker = (iii: ExtensionIii): Layer.Layer<IIIWorker> =>
  Layer.succeed(IIIWorker, {
    // Sent when the call runs, by `send` alone: nothing here closes over the request.
    invoke: (request) => Effect.suspend(() => send(iii, request)),
    // A page offers no events of its own, and the console client does not say who observes.
    isObserved: () => false,
    observerFilters: () => [],
    // Nor does it host one, so there is nobody to turn away.
    refuseObservers: () => Effect.void,
    name: `console-${iii.browserId}`,
    observe: (source, target, options) =>
      observer(iii, source, target, options),
    // The console client does not say how an observer fares: one it took counts as active.
    observerStates: (source, target) =>
      Stream.unwrap(
        observer(iii, source, target, {}).pipe(
          Effect.as(Stream.concat(Stream.succeed("active"), Stream.never))
        )
      ),
    // The browser SDK hands a new listener its state at once, and then every change of it: back is
    // connected after having been connected and lost. An older console has no listener.
    reconnects: Stream.callback<undefined>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let lost: boolean | undefined;
          try {
            return iii.addConnectionStateListener((state) => {
              if (state !== "connected") {
                lost = lost === undefined ? undefined : true;
                return;
              }
              if (lost === true) {
                Queue.offerUnsafe(queue, undefined);
              }
              lost = false;
            });
          } catch {
            return constVoid;
          }
        }),
        (remove) => Effect.sync(remove)
      )
    ),
    register: (id: string, handler: Handler) =>
      Effect.acquireRelease(
        Effect.sync(() =>
          iii.on(id, async (payload: unknown) => {
            await handler(payload, {
              invocation: undefined,
              parent: undefined,
            });
          })
        ),
        (off) => Effect.sync(off)
      ).pipe(Effect.asVoid),
    // A page has nothing to drain: its handlers only re-read.
    shutdownGrace: Duration.zero,
  });
