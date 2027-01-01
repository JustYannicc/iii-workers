// How the worker reaches the shop: one seam. A request is shaped as web-sessions' `json` call takes
// it (account or guest, method, path, query, body, origin): the JSON call the shop's own web app
// makes. Two routes serve it: `webSessions` (src/migros/web-sessions.ts), the real shop through the
// web-sessions worker, and `standIn`, a shop written for proofs (stand-in/), reached over plain
// HTTP. No credential ever reaches this worker.
import {
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Schema,
  Semaphore,
} from "effect";
import { NeedsPerson, SiteUnavailable, TooFast } from "web-sessions/contracts";
import type { CallFailure } from "web-sessions/contracts";

import type { NeedsAnotherRoute } from "./contracts.ts";

/** The shop's site, and its second origin (a receipt's lines live there). */
export const SITE = "https://www.migros.ch";
export const ACCOUNT_SITE = "https://account.migros.ch";

/** A JSON call, in the fields web-sessions' `json` takes. */
export interface ShopRequest {
  /** The account's name; the default account when absent. Ignored for a guest. */
  readonly account?: string | undefined;
  /** As any visitor, signed out (the catalogue), rather than as the account. */
  readonly guest: boolean;
  /** At an address this worker guessed: never sent to the real shop (src/migros/web-sessions.ts). */
  readonly guess?: true;
  /** The origin the endpoint lives on, when it is not the site's first. */
  readonly origin?: string | undefined;
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  readonly path: string;
  readonly query?: Readonly<Record<string, string>> | undefined;
  readonly body?: unknown;
}

export interface ShopAnswer {
  readonly status: number;
  readonly body: unknown;
}

// Keep the original failure until the caller knows whether the request changes anything.
export type RouteFailure = typeof CallFailure.Type | NeedsAnotherRoute;

export interface RouteShape {
  readonly send: (
    request: ShopRequest
  ) => Effect.Effect<ShopAnswer, RouteFailure>;
}

export class Route extends Context.Service<Route, RouteShape>()(
  "migros/Route"
) {}

const queryString = (query: ShopRequest["query"]) => {
  const text = new URLSearchParams(query ?? {}).toString();
  return text === "" ? "" : `?${text}`;
};

/** The stand-in serves each origin under a prefix: /www or /account. */
const prefixOf = (origin: string | undefined) =>
  origin === ACCOUNT_SITE ? "account" : "www";

const NeedsWhy = Schema.Struct({ why: NeedsPerson.fields.why });

/**
 * A shop written for proofs, at `base` (stand-in/serve.ts). It plays the session's part too: the
 * account goes in a header, and its sign-in states come back as the web sessions route will
 * report them (401 with a reason, 429).
 */
export const standIn = (base: string) =>
  Layer.succeed(Route, {
    send: (request) =>
      Effect.gen(function* standInSend() {
        const answer = yield* Effect.tryPromise(async () => {
          const response = await fetch(
            `${base}/${prefixOf(request.origin)}${request.path}${queryString(request.query)}`,
            {
              ...(request.body === undefined
                ? {}
                : { body: JSON.stringify(request.body) }),
              headers: {
                "content-type": "application/json",
                ...(request.guest
                  ? {}
                  : { "x-stand-in-account": request.account ?? "default" }),
              },
              method: request.method,
            }
          );
          const text = await response.text();
          return {
            body: text === "" ? null : (JSON.parse(text) as unknown),
            retryAfter: response.headers.get("retry-after"),
            status: response.status,
          };
        }).pipe(
          Effect.mapError(
            () =>
              new SiteUnavailable({
                reason: "The stand-in shop did not return a readable answer.",
                site: "migros",
              })
          )
        );
        if (answer.status === 429) {
          return yield* new TooFast({
            retry_after_ms: Number(answer.retryAfter ?? "60") * 1000,
            site: "migros",
          });
        }
        if (answer.status === 401) {
          const { why } = yield* Schema.decodeUnknownEffect(NeedsWhy)(
            answer.body
          ).pipe(Effect.orElseSucceed(() => ({ why: "signed_out" as const })));
          return yield* new NeedsPerson({
            account: request.account ?? "default",
            site: "migros",
            fix: "Sign in again on Connect's page in iii.",
            why,
          });
        }
        return { body: answer.body, status: answer.status };
      }),
  });

/**
 * At a person's pace: requests for one account (or signed out) go one at a time, at least `gap`
 * apart. Never faster than someone clicking through the shop.
 */
export const paced = <R>(gap: Effect.Effect<Duration.Duration, never, R>) =>
  Layer.effect(
    Route,
    Effect.gen(function* pacedRoute() {
      const inner = yield* Route;
      const context = yield* Effect.context<R>();
      const lanes = new Map<
        string,
        { lock: Semaphore.Semaphore; last: number | undefined }
      >();
      const laneOf = (key: string) => {
        const found = lanes.get(key);
        if (found !== undefined) {
          return found;
        }
        const made = { last: undefined, lock: Semaphore.makeUnsafe(1) };
        lanes.set(key, made);
        return made;
      };
      return {
        send: (request) => {
          const lane = laneOf(
            request.guest ? "guest" : `as:${request.account ?? ""}`
          );
          return lane.lock.withPermits(1)(
            Effect.gen(function* pacedSend() {
              const wait = Duration.toMillis(
                yield* gap.pipe(Effect.provideContext(context))
              );
              const now = yield* Clock.currentTimeMillis;
              if (lane.last !== undefined && now - lane.last < wait) {
                yield* Effect.sleep(Duration.millis(wait - (now - lane.last)));
              }
              return yield* inner.send(request).pipe(
                Effect.ensuring(
                  Clock.currentTimeMillis.pipe(
                    Effect.flatMap((sent) =>
                      Effect.sync(() => {
                        lane.last = sent;
                      })
                    )
                  )
                )
              );
            })
          );
        },
      };
    })
  );
