/* oxlint-disable max-classes-per-file -- the two doors to ASVZ share one shape and one file. */
// How a request reaches ASVZ. Two doors, one shape: `Public` for what anyone can read (the
// timetable search on www.asvz.ch, a lesson on schalter.asvz.ch), `Session` for what is read or
// done as a signed-in member. Both are taken in turn through `Pace`, and only the paths the
// site's own pages call are ever built (see the README's table).
import { Context, Effect, Layer, Predicate, Schema } from "effect";
import { EvlogLogger } from "iii-effect";
import { fetch, ProxyAgent, Socks5ProxyAgent } from "undici";
import type { ApprovedJsonIntent } from "web-sessions/site";

import { routeNamed, routeProxy } from "./egress.ts";
import type { SessionRefused, SignInRequired } from "./failures.ts";
import {
  AsvzRefused,
  AsvzUnavailable,
  ExitNodeRequired,
  UnexpectedAnswer,
} from "./failures.ts";
import { Pace } from "./pace.ts";

/**
 * The agent for a proxy address. A SOCKS5 proxy is given host names, never addresses, so names
 * resolve at the exit node too (what `socks5h` means; undici's agent takes it as `socks5`).
 */
const agentOf = (proxy: string) =>
  /^socks5?h?:/u.test(proxy)
    ? new Socks5ProxyAgent(proxy.replace(/^socks5?h?:/u, "socks5:"))
    : new ProxyAgent(proxy);

/** Where each site lives. The worker never sends anything anywhere else. */
export const ORIGINS = {
  schalter: "https://schalter.asvz.ch/tn-api/api",
  www: "https://www.asvz.ch",
} as const;
export type Origins = { readonly [K in keyof typeof ORIGINS]: string };

export interface Request {
  readonly site: keyof typeof ORIGINS;
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  /** A path under the site, starting with /, built only from the site's own calls. */
  readonly path: string;
  readonly query?: Readonly<Record<string, string>>;
  /** Sent as JSON. The site sends `{}` with its enrolment calls. */
  readonly body?: Schema.Json;
}

/** How long one request may take before it counts as lost. */
export const TIMEOUT_MS = 10_000;

/**
 * How long a signed-in request may take before it counts as lost: web-sessions waits up to its
 * `most_wait_ms` (30 seconds by default) for the account's turn, then sends.
 */
export const SESSION_TIMEOUT_MS = 45_000;

export interface Answer {
  readonly status: number;
  readonly body: unknown;
}

export interface PublicShape {
  /**
   * `proxy` is the exit-node route's proxy at the time of the call (`socks5h://…`, or an HTTP
   * proxy); empty means none, and nothing is sent.
   */
  readonly send: (
    request: Request,
    proxy: string
  ) => Effect.Effect<Answer, ExitNodeRequired | AsvzUnavailable>;
}

/** What anyone can read, sent through the exit node. */
export class Public extends Context.Service<Public, PublicShape>()(
  "asvz/Public"
) {}

type SessionFailure =
  | ExitNodeRequired
  | AsvzUnavailable
  | SignInRequired
  | SessionRefused;

export interface SessionShape {
  readonly send: (
    account: string | undefined,
    request: Request
  ) => Effect.Effect<Answer, SessionFailure>;
  /**
   * A write the person approved, as web-sessions' `approvedJson` built it from their approval:
   * web-sessions sends exactly that request, once.
   */
  readonly sendApproved: (
    intent: ApprovedJsonIntent
  ) => Effect.Effect<Answer, SessionFailure>;
}

/**
 * What is read or done as a signed-in member. The session, and the token ASVZ's app holds after
 * signing in, live with web-sessions (`src/session.ts`): this worker never sees either. It hands
 * over the request and gets the answer back.
 */
export class Session extends Context.Service<Session, SessionShape>()(
  "asvz/Session"
) {}

const urlOf = (origins: Origins, request: Request) => {
  const url = new URL(`${origins[request.site]}${request.path}`);
  for (const [key, value] of Object.entries(request.query ?? {})) {
    url.searchParams.append(key, value);
  }
  return url;
};

/**
 * The public door, through the proxy the exit-node route gives (SOCKS5, or an HTTP proxy). With
 * none it sends nothing; when the proxy cannot be reached the request fails, and nothing ever
 * falls back to a direct connection. `origins` is for tests, which stand in for ASVZ on loopback.
 */
export const publicLayer = (origins: Origins = ORIGINS) =>
  Layer.effect(
    Public,
    Effect.gen(function* publicDoor() {
      // One agent, for the proxy the route gives now; a changed proxy closes the old one.
      let current:
        | {
            readonly proxy: string;
            readonly agent: ProxyAgent | Socks5ProxyAgent;
          }
        | undefined;
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          await current?.agent.close();
        })
      );
      const agentFor = (proxy: string) => {
        if (current?.proxy !== proxy) {
          void current?.agent.close();
          current = { agent: agentOf(proxy), proxy };
        }
        return current.agent;
      };
      return {
        send: (request, proxy) =>
          Effect.gen(function* sending() {
            if (proxy === "") {
              return yield* new ExitNodeRequired({
                variable: "ASVZ_EGRESS_ROUTE",
              });
            }
            const url = urlOf(origins, request);
            const answer = yield* Effect.tryPromise({
              catch: (cause) =>
                new AsvzUnavailable({
                  reason:
                    cause instanceof Error && cause.cause instanceof Error
                      ? cause.cause.message
                      : String(cause),
                }),
              try: async (signal) => {
                const response = await fetch(url, {
                  ...(request.body === undefined
                    ? {}
                    : { body: JSON.stringify(request.body) }),
                  dispatcher: agentFor(proxy),
                  // A redirect is not followed: it could lead off ASVZ's own calls. A 3xx comes
                  // back as ASVZ's answer and is refused like any other status.
                  redirect: "manual",
                  headers: {
                    accept: "application/json",
                    ...(request.body === undefined
                      ? {}
                      : { "content-type": "application/json" }),
                  },
                  method: request.method,
                  signal: AbortSignal.any([
                    signal,
                    AbortSignal.timeout(TIMEOUT_MS),
                  ]),
                });
                const text = await response.text();
                return { body: parse(text), status: response.status };
              },
            });
            return answer;
          }),
      };
    })
  );

const parse = (text: string): unknown => {
  if (text === "") {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

/** ASVZ's reason for a refusal, from the shapes its app reads. */
export const reasonOf = (body: unknown): string => {
  if (Predicate.isString(body) && body !== "") {
    return body.slice(0, 500);
  }
  if (Predicate.hasProperty(body, "errors") && Array.isArray(body.errors)) {
    const first: unknown = body.errors.at(0);
    if (
      Predicate.hasProperty(first, "message") &&
      Predicate.isString(first.message)
    ) {
      return first.message;
    }
  }
  for (const key of ["message", "title", "errorStatus"]) {
    if (Predicate.hasProperty(body, key)) {
      const value = body[key];
      if (Predicate.isString(value) && value !== "") {
        return value;
      }
    }
  }
  return "no reason given";
};

// A status that may come from in front of ASVZ (a gateway, a timeout, a limit): the request may
// or may not have been taken, so it counts as lost, not as ASVZ saying no.
export const unsure = (status: number) =>
  status >= 500 || status === 408 || status === 429;

/**
 * The answer to a write: ASVZ took it, refused it, or (a gateway's 5xx, 408 or 429) it may have
 * happened, which `check` tells how to find out.
 */
export const written =
  (what: string, check: string) =>
  (answer: Answer): Effect.Effect<unknown, AsvzRefused | AsvzUnavailable> => {
    if (unsure(answer.status)) {
      return Effect.fail(
        new AsvzUnavailable({
          reason: `HTTP ${answer.status} on ${what}; it may have happened: ${check}`,
        })
      );
    }
    if (isOk(answer)) {
      return Effect.succeed(answer.body);
    }
    return Effect.fail(
      new AsvzRefused({ reason: reasonOf(answer.body), status: answer.status })
    );
  };

/** Whether ASVZ took the request. */
export const isOk = (answer: Answer) =>
  answer.status >= 200 && answer.status < 300;

/** A 2xx answer's body decoded with `schema`; any other status is ASVZ's refusal. */
export const accepted =
  <S extends Schema.Codec<unknown, unknown>>(schema: S) =>
  (answer: Answer): Effect.Effect<S["Type"], AsvzRefused | UnexpectedAnswer> =>
    isOk(answer)
      ? Schema.decodeUnknownEffect(schema)(answer.body).pipe(
          Effect.mapError(
            (issue) =>
              new UnexpectedAnswer({ reason: String(issue).slice(0, 500) })
          )
        )
      : Effect.fail(
          new AsvzRefused({
            reason: reasonOf(answer.body),
            status: answer.status,
          })
        );

/** What a request learned, on the invocation's wide event. Never a body: it may be private. */
const noted = (request: Request) => (answer: Answer) =>
  Effect.gen(function* noting() {
    const log = yield* EvlogLogger;
    log.set({
      asvz: { path: request.path, site: request.site, status: answer.status },
    });
    return answer;
  });

/** A public request, in turn. */
export const publicly = (request: Request) =>
  Effect.gen(function* publicRequest() {
    const door = yield* Public;
    const pace = yield* Pace;
    // The route is asked when the turn comes: down by then, nothing is sent.
    return yield* pace
      .turn(
        routeProxy.pipe(Effect.flatMap((proxy) => door.send(request, proxy)))
      )
      .pipe(Effect.flatMap(noted(request)));
  });

/** A signed-in request in turn, with the route checked when its turn comes. */
const inTurn = <E, R>(request: Request, send: Effect.Effect<Answer, E, R>) =>
  Effect.gen(function* turning() {
    const pace = yield* Pace;
    // The same rule as the public door: no exit node, nothing sent.
    yield* routeNamed;
    return yield* pace.turn(
      Effect.gen(function* inItsTurn() {
        // Asked again now: a route unset, down or unproved while this waited stops it.
        yield* routeProxy;
        const answer = yield* send.pipe(
          // However the session sends it, a request that takes longer counts as lost: it may
          // still have reached ASVZ.
          Effect.timeoutOrElse({
            duration: SESSION_TIMEOUT_MS,
            orElse: () =>
              Effect.fail(
                new AsvzUnavailable({
                  reason: `no answer within ${SESSION_TIMEOUT_MS / 1000} seconds${request.method === "GET" ? "" : "; the change may still have reached ASVZ, so check before trying again"}`,
                })
              ),
          })
        );
        return yield* noted(request)(answer);
      })
    );
  });

/** A request as the account, in turn. */
export const signedIn = (account: string | undefined, request: Request) =>
  Effect.gen(function* signedInRequest() {
    const door = yield* Session;
    return yield* inTurn(request, door.send(account, request));
  });

/**
 * A write the person approved, in turn: `request` says what it is for the wide event, `intent` is
 * what web-sessions sends.
 */
export const signedInApproved = (
  request: Request,
  intent: ApprovedJsonIntent
) =>
  Effect.gen(function* approvedRequest() {
    const door = yield* Session;
    return yield* inTurn(request, door.sendApproved(intent));
  });
