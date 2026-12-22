// The route to the real shop: each request is one of the shop's own JSON calls, made by the
// web-sessions worker from a tab signed in as the account (or a visitor's, for the catalogue).
// This worker never holds a session, a cookie, a token or a password; web-sessions adds them.
// Its failures become this worker's own, so callers see one set whatever the route.
import { Effect, Layer, Match, Option, Schema } from "effect";
import type { IIIWorker } from "iii-effect";
import type { json } from "web-sessions/contracts";

import {
  NeedsAnotherRoute,
  NeedsPerson,
  RateLimited,
  ShopRefused,
  UnexpectedAnswer,
} from "../contracts.ts";
import { Route } from "../route.ts";
import type { RouteFailure, ShopRequest } from "../route.ts";
import { originOf, site } from "./site.ts";

const NOT_RUNNING =
  "web-sessions, which makes the shop's own calls from a browser session it holds for the account; it is not answering on this engine.";

const NO_TOKEN =
  "the token the shop's pages fetch for a signed-in customer, which web-sessions cannot fetch yet. Signing in again does not help.";

type Asked = Omit<typeof json.input.Type, "site">;

const AsSent = Schema.fromJsonString(Schema.Json);

/** What the request asks web-sessions for: only the fields it gives, never one set to nothing. */
const asked = (request: ShopRequest): Asked => {
  let call: Asked = { method: request.method, path: request.path };
  if (request.guest) {
    call = { ...call, guest: true };
  } else if (request.account !== undefined) {
    call = { ...call, account: request.account };
  }
  // The body as the pages send it: JSON, a field set to nothing left out.
  const body =
    request.body === undefined
      ? Option.none()
      : Schema.decodeUnknownOption(AsSent)(JSON.stringify(request.body));
  if (Option.isSome(body)) {
    call = { ...call, body: body.value };
  }
  const origin = originOf(request.origin);
  if (origin !== undefined) {
    call = { ...call, origin };
  }
  if (request.query !== undefined) {
    call = { ...call, query: { ...request.query } };
  }
  return call;
};

/** web-sessions' failure, as this worker's own. */
export const failureOf = (
  request: Pick<ShopRequest, "guest" | "path"> & { readonly method: string }
) =>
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

/**
 * The route, for a visitor's calls alone or for the account's too. A call as the account that the
 * shop would answer as signed out is refused here, with nothing sent: sent, it would mark an
 * account that is signed in as needing its person.
 */
export const webSessions = (calls: "visitor" | "account") =>
  Layer.effect(
    Route,
    Effect.gen(function* webSessionsRoute() {
      const context = yield* Effect.context<IIIWorker>();
      return {
        send: (request) =>
          request.guest || calls === "account"
            ? site.json(asked(request)).pipe(
                Effect.map(({ body, status }) => ({ body, status })),
                Effect.mapError(failureOf(request)),
                Effect.provide(context)
              )
            : Effect.fail(
                new NeedsAnotherRoute({
                  capability: "Acting as the account in Migros's online shop",
                  route: NO_TOKEN,
                })
              ),
      };
    })
  );
