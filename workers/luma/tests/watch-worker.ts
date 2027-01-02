// Luma watches on the in-memory worker, with Connect and public feeds standing in.
import assert from "node:assert/strict";

import { AccountNotFound, getAccount } from "connect/contracts";
import { withConnect } from "connect/testing";
import type { Answer } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import type { ObserverFilter, TestLayerOptions } from "iii-effect";
import {
  memoryState,
  CallFailed,
  call,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import { alertLive, observeAlerts } from "../src/alerts.ts";
import {
  eventNews,
  eventWatchStatus,
  watchEvent,
  lookAtEvents,
  onChange,
} from "../src/contracts.ts";
import type { Change } from "../src/contracts.ts";
import { eventWatching } from "../src/event-watch.ts";
import { webFetch } from "../src/feeds.ts";
import { handlers } from "../src/functions.ts";
import { SCOPE } from "../src/record.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { tick } from "../src/watch.ts";
import { event, inDays, ok } from "./fixtures.ts";

/** Watch a public feed without an account. Each queued failure rejects one raise. */
export const watchingWhile = (feed: (url: string) => string) => {
  const failures: string[] = [];
  const dispatched: (string | undefined)[] = [];
  const raised: Change[] = [];
  const standIns = serve(
    implement(onChange, (change) =>
      Effect.sync(() => {
        raised.push(change);
        return change;
      })
    ),
    implement(webFetch, ({ url }) =>
      Effect.sync(() => ({ body: feed(url), ok: true, status: 200 }))
    ),
    implement(getAccount, (input) =>
      Effect.fail(
        new AccountNotFound({
          available: [],
          service: input.service,
          sign_in_url: `http://127.0.0.1:3111/connect/start?service=${input.service}`,
        })
      )
    )
  );
  const current = { ...Schema.decodeUnknownSync(settings.schema)({}) };
  const filters: ObserverFilter[] = [];
  const state = memoryState();
  const worker = Layer.mergeAll(
    observeAlerts.pipe(Layer.provide(serve(...handlers, alertLive))),
    tick.layer,
    standIns
  ).pipe(
    Layer.provide([settings.of(current), keyValueStore({ scope: SCOPE })]),
    Layer.provideMerge(
      testLayer({
        state,
        onObserve: ({ source }) => {
          if (source.function_id === onChange.id) {
            filters.push(source.filters ?? {});
          }
        },
        observers: (id) => (id === onChange.id ? filters : []),
        intercept: (made, proceed) => {
          if (made.functionId !== onChange.id) {
            return proceed;
          }
          dispatched.push(made.dispatch);
          assert.equal(made.dispatch, "remote");
          const code = failures.shift();
          return code === undefined
            ? proceed
            : Effect.fail(
                new CallFailed({
                  code,
                  functionId: made.functionId,
                  message: `${code}: the engine did not take the event`,
                })
              );
        },
        name: "luma",
      })
    ),
    Layer.provideMerge(TestClock.layer())
  );
  return { current, dispatched, failures, filters, raised, state, worker };
};

const watch_id = "one-event";
export const beginEvent = call(watchEvent, {
  expires_at: inDays(1),
  thing: { event_id: event.id },
  watch_id,
});
export const status = call(eventWatchStatus, { watch_id });
export const pass = call(lookAtEvents, {});

export const following = (checkEveryMinutes = 10) => {
  const world = {
    observed: true,
    answer: ok({ ...event, spots_remaining: 0 }),
  };
  const told: string[][] = [];
  const options: TestLayerOptions = {
    observers: (id) =>
      id === eventNews.id && world.observed
        ? [{ "input.watch_id": { $eq: watch_id } }]
        : [],
    intercept: (made, proceed) => {
      if (made.functionId === eventNews.id) {
        const delivered = Schema.decodeUnknownSync(eventNews.input)(
          made.payload
        );
        told.push(delivered.items.map((item) => item.kind));
      }
      return proceed;
    },
  };
  const worker = withConnect(
    eventWatching.layer.pipe(
      Layer.provide([
        settings.of(
          Schema.decodeUnknownSync(settings.schema)({ checkEveryMinutes })
        ),
        keyValueStore({ scope: SCOPE }),
      ])
    ),
    () => world.answer,
    { ...options, service: service.service }
  );
  const returnToWatch = (answer: Answer) =>
    Effect.gen(function* comeBack() {
      world.observed = false;
      world.answer = answer;
      yield* pass;
      world.observed = true;
      return yield* pass;
    });
  return { ...worker, returnToWatch, told, world };
};
