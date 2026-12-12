// The route to the real shop: each request is one of the shop's own JSON calls, made by the
// web-sessions worker from a tab signed in as the account (or a visitor's, for the catalogue).
// This worker never holds a session, a cookie, a token or a password; web-sessions adds them.
// Its failures become this worker's own, so callers see one set whatever the route.
import { Effect, Layer, Match, Option, Schema } from "effect";
import type { IIIWorker } from "iii-effect";

import {
  NeedsAnotherRoute,
  NeedsPerson,
  RateLimited,
  ShopRefused,
  UnexpectedAnswer,
} from "../contracts.ts";
import { Route } from "../route.ts";
import type { RouteFailure, ShopRequest } from "../route.ts";
import { site } from "./site.ts";

const NOT_RUNNING =
  "web-sessions, which makes the shop's own calls from a browser session it holds for the account; it is not answering on this engine.";

/** As a visitor, or as the account (the default one when none is named). */
const whom = (request: ShopRequest) => {
  if (request.guest) {
    return { guest: true as const };
  }
  return request.account === undefined ? {} : { account: request.account };
};

/** The body, as the JSON web-sessions takes; the shop's own calls never send anything else. */
const bodyOf = (request: ShopRequest) =>
  Option.match(Schema.decodeUnknownOption(Schema.Json)(request.body), {
    onNone: () => ({}),
    onSome: (body) => ({ body }),
  });

/** What the request asks web-sessions for, without a field it leaves out. */
const asked = (request: ShopRequest) => ({
  ...whom(request),
  ...(request.body === undefined ? {} : bodyOf(request)),
  method: request.method,
  ...(request.origin === undefined ? {} : { origin: request.origin }),
  path: request.path,
  ...(request.query === undefined ? {} : { query: { ...request.query } }),
});

/** web-sessions' failure, as this worker's own. */
const failureOf = (request: ShopRequest) =>
  Match.type<Effect.Error<ReturnType<typeof site.json>>>().pipe(
    Match.tag(
      "NeedsPerson",
      ({ fix, why }): RouteFailure => new NeedsPerson({ fix, why })
    ),
    Match.tag(
      "TooFast",
      ({ retry_after_ms }): RouteFailure =>
        new RateLimited({ retryAfterSeconds: Math.ceil(retry_after_ms / 1000) })
    ),
    Match.tag(
      "NotAllowed",
      "PageChanged",
      "NotAsAgreed",
      ({ message }): RouteFailure =>
        new UnexpectedAnswer({
          reason: message,
          route: `${request.method} ${request.path}`,
        })
    ),
    Match.tag(
      "SiteUnavailable",
      ({ message }): RouteFailure =>
        new ShopRefused({ reason: message, status: 503 })
    ),
    Match.orElse(
      (): RouteFailure =>
        new NeedsAnotherRoute({
          capability: request.guest
            ? "Reading Migros's catalogue"
            : "Acting as the account in Migros's online shop",
          route: NOT_RUNNING,
        })
    )
  );

export const webSessions = Layer.effect(
  Route,
  Effect.gen(function* webSessionsRoute() {
    const context = yield* Effect.context<IIIWorker>();
    return {
      send: (request) =>
        site.json(asked(request)).pipe(
          Effect.map(({ body, status }) => ({ body, status })),
          Effect.mapError(failureOf(request)),
          Effect.provide(context)
        ),
    };
  })
);
