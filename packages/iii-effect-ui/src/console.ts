// A page in iii's console reaches the engine through the console tab's client, `host.iii`. This
// layer makes that client iii-effect's IIIWorker, so a page calls its worker's functions with
// `call(contract, input)` and observes them with `observe`, exactly as another worker does.
import type { ExtensionIii } from "@iii-dev/console-ui";
import { errorCode, errorMessage } from "@iii-dev/console-ui/format";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { IIIWorker, isRecord } from "iii-effect/client";
import type { Handler } from "iii-effect/client";
import { CallFailed, ObserveFailed } from "iii-effect/contract";

/** A failure the console's client rejected with, as the CallFailed `call` expects. */
const callFailed = (functionId: string, error: unknown) =>
  new CallFailed({
    code: errorCode(error) ?? "invocation_failed",
    functionId,
    message: errorMessage(error),
  });

/**
 * The console tab's client as an IIIWorker. Functions a page registers are the tab's own
 * (`<id>::<browserId>`, gone with the tab), and an observer whose target is one of them is pointed
 * at that full id, so `register` and `observe` pair up as they do in a worker.
 */
export const consoleWorker = (iii: ExtensionIii): Layer.Layer<IIIWorker> =>
  Layer.succeed(IIIWorker, {
    invoke: (request) => {
      const { functionId, namespace, payload, timeout } = request;
      if (!(payload === undefined || isRecord(payload))) {
        return Effect.fail(
          new CallFailed({
            code: "invalid_input",
            functionId,
            message: `${functionId} takes an object; the console sends only objects`,
          })
        );
      }
      return Effect.tryPromise({
        catch: (error) => callFailed(functionId, error),
        try: async () =>
          await iii.call(functionId, payload, {
            ...(namespace === undefined ? {} : { namespace }),
            ...(timeout === undefined
              ? {}
              : { timeoutMs: Duration.toMillis(timeout) }),
          }),
      });
    },
    // A page offers no events of its own, and the console client does not say who observes.
    isObserved: () => false,
    name: `console-${iii.browserId}`,
    observe: (source, target, options) =>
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
      ).pipe(Effect.asVoid),
    // The console's client says only that its connection changed, not whether it is back.
    reconnects: Stream.callback<undefined>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() =>
          iii.addConnectionStateListener(() => {
            Queue.offerUnsafe(queue, undefined);
          })
        ),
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
