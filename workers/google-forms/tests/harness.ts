// The worker's functions with connect standing in, answered by a fixed Google answer or by the
// in-memory fake of Google Forms (live/fake.ts), which refuses what Google refuses.
import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { request } from "signalbox-connect/contracts";
import { withConnect } from "signalbox-connect/testing";
import type { Answer, Sent } from "signalbox-connect/testing";

import fake from "../live/fake.ts";
import { functions } from "../src/functions.ts";

/** Google Forms as the fake plays it; each test names its own account, so its own forms. */
export const google = (sent: Sent): Answer =>
  fake.answer({ ...sent, account: sent.account ?? "work" }) ?? {
    body: { error: { message: "no route" } },
    status: 404,
  };

/** The functions against a fixed answer or a function of the request. */
export const forms = (answer: Answer | ((sent: Sent) => Answer) = google) =>
  withConnect(functions, answer);

/** As `forms`, and every wide event the calls wrote. */
export const watched = (answer: (sent: Sent) => Answer = google) => {
  const events: WideEvent[] = [];
  const connect = serve(
    implement(request, (input) =>
      Effect.sync(() => ({
        account: input.account ?? "work",
        ...answer(input),
      }))
    )
  );
  const layer = Layer.mergeAll(functions, connect).pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  return {
    events,
    run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        Effect.result(effect).pipe(Effect.provide(layer))
      ),
  };
};
