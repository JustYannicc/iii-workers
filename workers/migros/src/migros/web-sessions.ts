// The route to the real shop: each request is one of the shop's own JSON calls, made by the
// web-sessions worker from a tab signed in as the account (or a visitor's, for the catalogue).
// This worker never holds a session, a cookie, a token or a password; web-sessions adds them.
// Its failures become this worker's own, so callers see one set whatever the route.
import { Effect, Layer, Match, Option, Schema } from "effect";
import { neverLanded } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { json } from "web-sessions/contracts";

import {
  NeedsAnotherRoute,
  NeedsPerson,
  RateLimited,
  ShopRefused,
  UnexpectedAnswer,
  WriteUnknown,
} from "../contracts.ts";
import { Route } from "../route.ts";
import type { RouteFailure, ShopAnswer, ShopRequest } from "../route.ts";
import { originOf, site } from "./site.ts";

const NOT_RUNNING =
  "web-sessions, which makes the shop's own calls from a browser session it holds for the account; it is not answering on this engine.";

const GUESSED =
  "the address the shop's own pages use for this, which this worker does not know yet. Signing in again does not help.";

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
  Match.type<RouteFailure>().pipe(
    Match.tag("NeedsAnotherRoute", (failure) => failure),
    Match.tag("NeedsPerson", ({ fix, why }) => new NeedsPerson({ fix, why })),
    Match.tag(
      "TooFast",
      ({ retry_after_ms }) =>
        new RateLimited({ retryAfterSeconds: Math.ceil(retry_after_ms / 1000) })
    ),
    Match.tag(
      "NotAllowed",
      "PageChanged",
      "NotAsAgreed",
      ({ message }) =>
        new UnexpectedAnswer({
          reason: message,
          route: `${request.method} ${request.path}`,
        })
    ),
    Match.tag(
      "SiteUnavailable",
      ({ message }) => new ShopRefused({ reason: message, status: 503 })
    ),
    Match.orElse(
      () =>
        new NeedsAnotherRoute({
          capability: request.guest
            ? "Reading Migros's online shop as a visitor"
            : "Acting as the account in Migros's online shop",
          route: NOT_RUNNING,
        })
    )
  );

// JSON calls have no committing step (MaybeDone belongs to runs). TooFast can mean
// local pacing or a 429 after sending. SiteUnavailable includes a broken response body.
const mayHaveActed = (failure: RouteFailure) => {
  switch (failure._tag) {
    case "CallFailed": {
      return !neverLanded(failure, json);
    }
    case "SiteUnavailable": {
      return failure.kind !== "setup";
    }
    case "TooFast": {
      return true;
    }
    case "NeedsPerson":
    case "PageChanged":
    case "NotAsAgreed": {
      return (failure.acted?.length ?? 0) > 0;
    }
    case "NeedsAnotherRoute":
    case "NotAllowed":
    case "RouteUnavailable":
    case "UnknownSite": {
      return false;
    }
    default: {
      return failure satisfies never;
    }
  }
};

/** Only the actual write uses this. Searches, quotes and previews can also be POSTs. */
export const afterWrite = (
  request: Pick<ShopRequest, "path"> & { readonly method: string },
  check: WriteUnknown["check"]
) => {
  const refused = failureOf({ ...request, guest: false });
  return <R>(sent: Effect.Effect<ShopAnswer, RouteFailure, R>) =>
    sent.pipe(
      Effect.mapError((failure) =>
        mayHaveActed(failure) ? new WriteUnknown({ check }) : refused(failure)
      ),
      Effect.flatMap((answer) => {
        const { status } = answer;
        // A redirect or a gateway error can follow a successful change.
        return status < 200 ||
          (status >= 300 && status < 400) ||
          status === 408 ||
          status === 429 ||
          status >= 500
          ? Effect.fail(new WriteUnknown({ check }))
          : Effect.succeed(answer);
      })
    );
};

/**
 * The route: each request made by web-sessions, as the account or as a visitor. A read at a
 * guessed address is `refused` with nothing sent, or `sent` to a stand-in, which answers it.
 */
export const webSessions = (guesses: "refused" | "sent") =>
  Layer.effect(
    Route,
    Effect.gen(function* webSessionsRoute() {
      const context = yield* Effect.context<IIIWorker>();
      return {
        send: (request) =>
          request.guess === true && guesses === "refused"
            ? Effect.fail(
                new NeedsAnotherRoute({
                  capability: "Reading this in Migros's online shop",
                  route: GUESSED,
                })
              )
            : site.json(asked(request)).pipe(
                Effect.map(({ body, status }) => ({ body, status })),
                Effect.provide(context)
              ),
      };
    })
  );
