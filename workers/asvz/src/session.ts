// The signed-in door: each request goes to web-sessions, which holds the account's session and
// ASVZ's token and adds them, so this worker sees neither. web-sessions makes the request, so it
// is the one held to the worker's exit-node route: every call requires the route
// (`require_egress`), and web-sessions refuses before sending unless the account leaves by it.
import { Effect, Layer } from "effect";
import { call } from "iii-effect";
import { json } from "web-sessions/contracts";

import { routeName } from "./egress.ts";
import { AsvzUnavailable, SessionRefused, SignInRequired } from "./failures.ts";
import { Session, SESSION_TIMEOUT_MS } from "./http.ts";
import type { Request } from "./http.ts";
import { API_PATH, asvzSite } from "./site.ts";

/** web-sessions' JSON call, built field by field: only what the request has is sent. */
type JsonInput = {
  -readonly [K in keyof typeof json.input.Type]: (typeof json.input.Type)[K];
};

const refused = (account: string, reason: string) =>
  new SessionRefused({ account, reason });

/** One request as the account, through web-sessions; its failures say whether anything went out. */
const throughWebSessions = (account: string | undefined, request: Request) =>
  Effect.gen(function* sending() {
    const shown = account ?? "default";
    const input: JsonInput = {
      method: request.method,
      path: `${API_PATH}${request.path}`,
      require_egress: yield* routeName,
      site: asvzSite.site.id,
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
    const answer = yield* call(
      json,
      input,
      // Past the worker's own limit on a signed-in request, so that limit, which says whether a
      // change may have happened, is the one that ends the wait.
      { timeout: SESSION_TIMEOUT_MS + 5000 }
    ).pipe(
      Effect.catchTags({
        CallFailed: (failed) =>
          Effect.fail(
            new AsvzUnavailable({
              reason: `web-sessions did not answer: ${failed.message}`,
            })
          ),
        NeedsPerson: (needs) =>
          Effect.fail(
            new SignInRequired({ account: needs.account, reason: needs.fix })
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
        // web-sessions' own pace, before sending, or ASVZ's 429, after: which is not said, so
        // it may have reached ASVZ, and a change may have happened.
        TooFast: (fast) => {
          const wait = `try again in ${Math.ceil(fast.retry_after_ms / 1000)} seconds`;
          return Effect.fail(
            new AsvzUnavailable({
              reason:
                request.method === "GET"
                  ? `web-sessions' pace, or ASVZ answered 429; ${wait}`
                  : `web-sessions' pace, or ASVZ answered 429; the change may have happened, so check before trying again (${wait})`,
            })
          );
        },
        UnknownSite: () =>
          Effect.fail(
            refused(
              shown,
              "ASVZ is not registered with web-sessions, so no account can be signed in and nothing signed in is sent: web-sessions does not hold the sign-in and its own checks of an account to the exit-node route"
            )
          ),
      })
    );
    return { body: answer.body, status: answer.status };
  });

/**
 * The signed-in door. ASVZ's description is not registered with web-sessions: web-sessions holds
 * each call to a route, but not the sign-in and its own checks of an account, which would reach
 * ASVZ from the engine's network. So no account can be signed in, and each call fails with
 * UnknownSite, here SessionRefused, before anything is sent.
 */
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
    };
  })
);
