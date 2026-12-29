/* oxlint-disable max-classes-per-file -- the two doors to ASVZ share one shape and one file. */
// How a request reaches ASVZ. Two doors, one shape: `Public` for what anyone can read (the
// timetable search on www.asvz.ch, a lesson on schalter.asvz.ch), `Session` for what is read or
// done as a signed-in member. Both take their turns through `Pace`, and only the paths the
// site's own pages call are ever built (see the README's table).
import { Context, Effect, Predicate, Schema } from "effect";
import { EvlogLogger } from "iii-effect";
import type { ApprovedJsonIntent } from "web-sessions/site";

import type { SessionRefused, SignInRequired } from "./failures.ts";
import { AsvzRefused, AsvzUnavailable, UnexpectedAnswer } from "./failures.ts";
import { Pace } from "./pace.ts";
import type { Lane } from "./pace.ts";

export interface Request {
  readonly site: "www" | "schalter";
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  /** A path under the site, starting with /, built only from the site's own calls. */
  readonly path: string;
  readonly query?: Readonly<Record<string, string>>;
  /** Sent as JSON. The site sends `{}` with its enrolment calls. */
  readonly body?: Schema.Json;
}

/**
 * Up to 16 turns for a renewed GET at the default pace. Count the GET twice,
 * restore and its fallback, four home visits, six turns for checks (the app may
 * leave for the login during a gap or a check), and the two login cookie pages.
 * 30 s for a busy first turn + 15 gaps of 2 s + 30 s on the app and its API
 * + 28 s for the other loads and replies. Other traffic can still delay a turn.
 */
export const SESSION_TIMEOUT_MS = 118_000;

export interface Answer {
  readonly status: number;
  readonly body: unknown;
}

export type GuestRead = Request & { readonly method: "GET" };

export interface PublicShape {
  readonly send: (
    request: GuestRead
  ) => Effect.Effect<Answer, AsvzUnavailable | SessionRefused>;
}

/** A timetable read without a member session. */
export class Public extends Context.Service<Public, PublicShape>()(
  "asvz/Public"
) {}

type SessionFailure = AsvzUnavailable | SignInRequired | SessionRefused;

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

// A status of a change that may come from in front of ASVZ (a gateway, a timeout, a limit), or a
// redirect, which does not say what became of it: the change may or may not have been taken, so it
// counts as lost, not as ASVZ saying no.
export const unsure = (status: number) =>
  (status >= 300 && status < 400) ||
  status >= 500 ||
  status === 408 ||
  status === 429;

/**
 * The answer to a write: ASVZ took it, refused it, or (a redirect, a gateway's 5xx, 408 or 429) it may
 * have happened, which `check` tells how to find out.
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

/** The same for a write whose answer says more: one that cannot be read leaves open whether it happened. */
export const writtenAs =
  <S extends Schema.Codec<unknown, unknown>>(
    schema: S,
    what: string,
    check: string
  ) =>
  (answer: Answer): Effect.Effect<S["Type"], AsvzRefused | AsvzUnavailable> =>
    written(
      what,
      check
    )(answer).pipe(
      Effect.flatMap((body) =>
        Schema.decodeUnknownEffect(schema)(body).pipe(
          // Never the issue's words, which quote the answer.
          Effect.mapError(
            () =>
              new AsvzUnavailable({
                reason: `an answer this worker cannot read on ${what}; it may have happened: ${check}`,
              })
          )
        )
      )
    );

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

/** Both kinds of request share one pace. */
const inTurn = <E, R>(
  lane: Lane,
  request: Request,
  send: Effect.Effect<Answer, E, R>
) =>
  Effect.gen(function* turning() {
    const pace = yield* Pace;
    return yield* pace.turn(
      lane,
      Effect.gen(function* inItsTurn() {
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

/** A public request, with no account. */
export const publicly = (request: GuestRead) =>
  Effect.gen(function* publicRequest() {
    const door = yield* Public;
    return yield* inTurn("public", request, door.send(request));
  });

/** A request as the account, in turn. */
export const signedIn = (account: string | undefined, request: Request) =>
  Effect.gen(function* signedInRequest() {
    const door = yield* Session;
    return yield* inTurn(
      { account: account ?? null },
      request,
      door.send(account, request)
    );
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
    return yield* inTurn(
      { account: intent.request.account ?? null },
      request,
      door.sendApproved(intent)
    );
  });
