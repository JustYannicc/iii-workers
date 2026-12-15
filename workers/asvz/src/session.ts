// The signed-in door: each request goes to web-sessions, which holds the account's session and
// ASVZ's token and adds them, so this worker sees neither. web-sessions makes the request, so it
// is the one held to the worker's exit-node route: the site requires the route for every account
// (`require_egress`), each read requires it again, and web-sessions refuses before sending unless
// the account leaves by it. A write the person approved goes as approvedJson built it, once.
import { Effect, Layer } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { json, listAccounts } from "web-sessions/contracts";
import type { Failure as WebSessionsFailures } from "web-sessions/contracts";
import type { ApprovedJsonIntent } from "web-sessions/site";

import { routeName } from "./egress.ts";
import {
  AsvzUnavailable,
  SessionRefused,
  SIGN_IN_UNAVAILABLE,
  SignInRequired,
} from "./failures.ts";
import { Session, SESSION_TIMEOUT_MS } from "./http.ts";
import type { Request } from "./http.ts";
import { API_PATH, asvzKit, SITE_ID } from "./site.ts";

/** web-sessions' JSON call, built field by field: only what the request has is sent. */
type JsonInput = {
  -readonly [K in keyof typeof json.input.Type]: (typeof json.input.Type)[K];
};

const refused = (account: string, reason: string) =>
  new SessionRefused({ account, reason });

/** web-sessions' answer, or its failure said as whether anything reached ASVZ. */
const answered = (
  shown: string,
  method: string,
  sent: Effect.Effect<
    typeof json.output.Type,
    typeof WebSessionsFailures.Type,
    IIIWorker
  >
) =>
  sent.pipe(
    Effect.map((answer) => ({ body: answer.body, status: answer.status })),
    Effect.catchTags({
      // No answer in time: a change may still have been sent, since web-sessions waits for the
      // account's turn before it sends.
      CallFailed: (failed) =>
        Effect.fail(
          new AsvzUnavailable({
            reason:
              method === "GET"
                ? `web-sessions did not answer: ${failed.message}`
                : `web-sessions did not answer (${failed.message}); the change may have happened, so check before trying again`,
          })
        ),
      // A committing step that acted and then lost its answer: the write may have happened.
      MaybeDone: (maybe) =>
        Effect.fail(
          new AsvzUnavailable({
            reason: `${maybe.message}; the change may have happened, so check before trying again`,
          })
        ),
      NeedsPerson: (needs) =>
        Effect.fail(
          new SignInRequired({
            account: needs.account,
            reason: SIGN_IN_UNAVAILABLE,
          })
        ),
      NotAllowed: (not) => Effect.fail(refused(shown, not.reason)),
      NotAsAgreed: (not) => Effect.fail(refused(shown, not.message)),
      PageChanged: (changed) => Effect.fail(refused(shown, changed.message)),
      RouteUnavailable: (unavailable) =>
        Effect.fail(refused(shown, unavailable.message)),
      // The site's answer was not JSON, or web-sessions' stores did not answer: the request
      // may have reached ASVZ.
      SiteUnavailable: (unavailable) =>
        Effect.fail(new AsvzUnavailable({ reason: unavailable.reason })),
      // web-sessions' own pace, before sending, or ASVZ's 429, after: which is not said, so it
      // may have reached ASVZ, and a change may have happened.
      TooFast: (fast) => {
        const wait = `try again in ${Math.ceil(fast.retry_after_ms / 1000)} seconds`;
        return Effect.fail(
          new AsvzUnavailable({
            reason:
              method === "GET"
                ? `web-sessions' pace, or ASVZ answered 429; ${wait}`
                : `web-sessions' pace, or ASVZ answered 429; the change may have happened, so check before trying again (${wait})`,
          })
        );
      },
      UnknownSite: () =>
        Effect.fail(
          refused(
            shown,
            "ASVZ is not registered with web-sessions, so no account can be signed in and nothing signed in is sent; the worker registers it only with a route named in ASVZ_EGRESS_ROUTE"
          )
        ),
    })
  );

/** One request as the account, through web-sessions; its failures say whether anything went out. */
const throughWebSessions = (account: string | undefined, request: Request) =>
  Effect.gen(function* sending() {
    const input: JsonInput = {
      method: request.method,
      path: `${API_PATH}${request.path}`,
      require_egress: yield* routeName,
      site: SITE_ID,
    };
    if (account !== undefined) {
      input.account = account;
    }
    if (request.body !== undefined) {
      input.body = request.body;
    }
    if (request.query !== undefined) {
      input.query = request.query;
    }
    return yield* answered(
      account ?? "default",
      request.method,
      call(
        json,
        input,
        // Past the worker's own limit on a signed-in request, so that limit, which says whether
        // a change may have happened, is the one that ends the wait.
        { timeout: SESSION_TIMEOUT_MS + 5000 }
      )
    );
  });

/** A write the person approved, as approvedJson built it: web-sessions sends it once. */
const approvedThroughWebSessions = (intent: ApprovedJsonIntent) =>
  answered(intent.request.account, intent.request.method, asvzKit.json(intent));

/** The signed-in door: each request through web-sessions, held to the exit-node route. */
export const sessionLive = Layer.effect(
  Session,
  Effect.gen(function* opening() {
    // What a request needs from the worker (the engine, the settings), taken once.
    const context =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof throughWebSessions>>
      >();
    return {
      send: (account, request) =>
        throughWebSessions(account, request).pipe(
          Effect.provideContext(context)
        ),
      sendApproved: (intent) =>
        approvedThroughWebSessions(intent).pipe(Effect.provideContext(context)),
    };
  })
);

/**
 * The account a write the person approved goes as: the one named, or, when none is, web-sessions'
 * only ASVZ account. An approved write names its account, so with several the call is refused.
 */
export const accountFor = (account: string | undefined) =>
  account === undefined
    ? call(listAccounts, { site: SITE_ID }).pipe(
        Effect.mapError(() =>
          refused("default", "web-sessions could not list ASVZ's accounts")
        ),
        Effect.flatMap(
          ({
            accounts,
          }): Effect.Effect<string, SignInRequired | SessionRefused> => {
            const [only, ...more] = accounts;
            if (only === undefined) {
              return Effect.fail(
                new SignInRequired({
                  account: "default",
                  reason: SIGN_IN_UNAVAILABLE,
                })
              );
            }
            return more.length > 0
              ? Effect.fail(
                  refused(
                    "default",
                    `name the account: ${accounts.map((known) => known.account).join(", ")}`
                  )
                )
              : Effect.succeed(only.account);
          }
        )
      )
    : Effect.succeed(account);
