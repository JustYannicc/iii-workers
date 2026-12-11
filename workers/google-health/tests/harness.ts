// The worker's functions on a test worker, with connect standing in and Google Health answered
// by the fake in live/fake-api.ts. Days are counted back from today (UTC), as the pull counts them.
import { request } from "connect/contracts";
import { withConnect } from "connect/testing";
import type { Answer, ConnectFailure, Sent } from "connect/testing";
import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { answerHealth } from "../live/fake-api.ts";
import type { HealthData } from "../live/fake-api.ts";
import { functions as served } from "../src/functions.ts";
import { addDays } from "../src/points.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";

export const today = new Date().toISOString().slice(0, 10);

/** The day `days` before today, YYYY-MM-DD. */
export const ago = (days: number) => addDays(today, -days);

/** A moment on the day `days` before today, at a UTC time such as 07:05:00. */
export const at = (days: number, time: string) => `${ago(days)}T${time}Z`;

export const tunedWith = (tuned: Partial<Settings> = {}) =>
  served.pipe(
    Layer.provide(
      settings.of({
        backfillFrom: "",
        pageSize: 1000,
        rereadDays: 3,
        rereadEveryMinutes: 60,
        requestsPerPull: 30,
        ...tuned,
      })
    )
  );

type Reply = Answer | ConnectFailure;

/** Answer from fake data, or from a function that may answer first (a failure, a 429). */
export const standIn = (
  data: HealthData,
  tuned: Partial<Settings> = {},
  first?: (sent: Sent, index: number) => Reply | undefined
) => {
  let index = 0;
  return withConnect(
    tunedWith(tuned),
    (sent) => {
      const given = first?.(sent, index);
      index += 1;
      return (
        given ??
        answerHealth(data, sent) ?? {
          body: { error: { code: 404, message: "Not Found" } },
          status: 404,
        }
      );
    },
    { service: service.service }
  );
};

/** The same, keeping every wide event the worker writes. */
export const watched = (data: HealthData) => {
  const events: WideEvent[] = [];
  const connect = serve(
    implement(request, (sent: Sent) =>
      Effect.sync(() => ({
        account: sent.account ?? "personal",
        content_type: "application/json",
        headers: {},
        labels: [],
        ...(answerHealth(data, sent) ?? { body: {}, status: 404 }),
      }))
    )
  );
  const layer = Layer.mergeAll(tunedWith(), connect).pipe(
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
