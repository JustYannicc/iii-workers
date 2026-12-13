import { request } from "connect/contracts";
import { asSent, withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
// The worker's functions with connect standing in, answered either by a fixed Google answer or by
// the in-memory fake of Google Slides (live/fake.ts), which refuses a request Google would refuse.
import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import fake from "../live/fake.ts";
import { functions } from "../src/functions.ts";
import { DEFAULTS, settings } from "../src/settings.ts";
import { ImageHost } from "../src/thumbnail.ts";

/** Google's image host as a test plays it: every link it is asked for, and these bytes. */
export const imageHost = (bytes: Uint8Array) => {
  const fetched: string[] = [];
  const host = Layer.succeed(ImageHost)((url) =>
    Effect.sync(() => {
      fetched.push(url.href);
      return new Uint8Array(bytes).buffer;
    })
  );
  return { fetched, host };
};

const served = (
  limits: Partial<Record<keyof typeof DEFAULTS, number>>,
  images: Layer.Layer<never> = Layer.empty
) =>
  functions.pipe(
    Layer.provide(
      Layer.mergeAll(settings.of({ ...DEFAULTS, ...limits }), images)
    )
  );

/** Google as the fake plays it, for the account named (each test names its own, for a fresh deck). */
export const google = (sent: Sent): Answer =>
  fake.answer({ ...sent, account: sent.account ?? "work" }) ?? {
    body: { error: { message: "no route" } },
    status: 404,
  };

/** The functions against a fixed answer or a function of the request. */
export const slides = (
  answer: Answer | ((sent: Sent) => Answer) = google,
  limits: Partial<Record<keyof typeof DEFAULTS, number>> = {},
  images: Layer.Layer<never> = Layer.empty
) => withConnect(served(limits, images), answer);

/** As `slides`, and every wide event the calls wrote. */
export const watched = (answer: (sent: Sent) => Answer = google) => {
  const events: WideEvent[] = [];
  const connect = serve(
    implement(request, (asked) =>
      Effect.sync(() => {
        const input = asSent(asked);
        return { account: input.account ?? "work", ...answer(input) };
      })
    )
  );
  const layer = Layer.mergeAll(served({}), connect).pipe(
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
