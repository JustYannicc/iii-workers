// Testing a service worker without an engine, connect or the service (`signalbox-connect/testing`):
// its functions on a test worker, with a stand-in for connect::request that records what it was
// asked and answers as the service would.
import { Effect, Layer } from "effect";
import { implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { request } from "./contracts.ts";

/** What the service answers: a status and a body, as connect::request passes it on. */
export interface Answer {
  readonly status: number;
  readonly body: unknown;
}

/** One request a function asked connect to send. */
export type Sent = typeof request.input.Type;

/**
 * Serve `functions` with connect standing in. `answer` is the service's answer to every request,
 * or a function of the request. Answers are made as the account named, or as `work`.
 */
export const withConnect = (
  functions: Layer.Layer<never, never, IIIWorker>,
  answer: Answer | ((sent: Sent) => Answer)
) => {
  const sent: Sent[] = [];
  const connect = serve(
    implement(request, (input) =>
      Effect.sync(() => {
        sent.push(input);
        const reply = typeof answer === "function" ? answer(input) : answer;
        return { account: input.account ?? "work", ...reply };
      })
    )
  );
  const layer = Layer.mergeAll(functions, connect).pipe(
    Layer.provideMerge(testLayer())
  );
  return {
    /** Run an effect, usually a `call` of one of the functions, and get its result. */
    run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        Effect.result(effect).pipe(Effect.provide(layer))
      ),
    sent,
  };
};
