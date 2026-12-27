// Both kinds of request go through web-sessions. Only a member call uses the
// account's session. The public timetable is read as a visitor.
import { Effect, Layer } from "effect";
import { call, neverLanded } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { json, listAccounts } from "web-sessions/contracts";
import type {
  Failure as WebSessionsFailures,
  RouteUnavailable,
} from "web-sessions/contracts";
import type { ApprovedJsonIntent } from "web-sessions/site";

import { AsvzUnavailable, SessionRefused, SignInRequired } from "./failures.ts";
import { Public, Session, SESSION_TIMEOUT_MS } from "./http.ts";
import type { GuestRead, Request } from "./http.ts";
import { API_PATH, asvzKit, SITE_ID } from "./site.ts";

/** web-sessions' JSON call, built field by field: only what the request has is sent. */
type JsonInput = {
  -readonly [K in keyof typeof json.input.Type]: (typeof json.input.Type)[K];
};

const refused = (account: string, reason: string) =>
  new SessionRefused({ account, reason });

// Route diagnostics may include network details. Give callers the next step from the state alone.
const routeAdvice = {
  browser_takes_no_proxy:
    "needs a browser that supports a proxy per tab. Check the browser worker.",
  down: "is down or unverified. Check the route and its exit node in Tailscale settings.",
  elsewhere: "runs elsewhere. Check the ASVZ route in web-sessions settings.",
  exit_offline:
    "is unavailable: its exit node is offline. Turn that device on and try again.",
  no_tailscale:
    "could not be checked. Check that the Tailscale worker is running.",
  starting:
    "is not ready. Check its status in Tailscale settings before trying again.",
} satisfies Record<NonNullable<RouteUnavailable["state"]>, string>;

const routeFix = ({ egress, state }: RouteUnavailable) => {
  const route =
    egress !== undefined && /^[a-z0-9][a-z0-9 _-]{0,31}$/iu.test(egress)
      ? `Route “${egress}”`
      : "The selected route";
  const advice =
    state === undefined
      ? "is unavailable. Check the ASVZ route in web-sessions settings."
      : routeAdvice[state];
  return `${route} ${advice}`;
};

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
      // account's turn before it sends. A call it surely never ran sent nothing.
      CallFailed: (failed) =>
        Effect.fail(
          method !== "GET" && neverLanded(failed, json)
            ? refused(shown, `nothing was sent: ${failed.message}`)
            : new AsvzUnavailable({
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
          new SignInRequired({ account: needs.account, reason: needs.fix })
        ),
      NotAllowed: (not) => Effect.fail(refused(shown, not.reason)),
      NotAsAgreed: (not) => Effect.fail(refused(shown, not.message)),
      PageChanged: (changed) => Effect.fail(refused(shown, changed.message)),
      RouteUnavailable: (unavailable) =>
        Effect.fail(refused(shown, routeFix(unavailable))),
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
            "ASVZ is not registered with web-sessions. Check that both workers are running."
          )
        ),
    })
  );

/** The endpoint fixes the host. The search lives on the website, lessons on the member app. */
const guestRead = (request: GuestRead) => {
  const input: JsonInput = {
    guest: true,
    method: "GET",
    path: request.site === "www" ? request.path : `${API_PATH}${request.path}`,
    site: SITE_ID,
  };
  if (request.query !== undefined) {
    input.query = request.query;
  }
  return answered(
    "guest",
    "GET",
    call(json, input, { reads: true, timeout: SESSION_TIMEOUT_MS + 5000 })
  ).pipe(
    Effect.catchTag("SignInRequired", ({ reason }) =>
      Effect.fail(refused("guest", reason))
    )
  );
};

export const publicLayer = Layer.effect(
  Public,
  Effect.gen(function* publicDoor() {
    const context =
      yield* Effect.context<Effect.Services<ReturnType<typeof guestRead>>>();
    return {
      send: (request) =>
        guestRead(request).pipe(Effect.provideContext(context)),
    };
  })
);

/** One request as the account, through web-sessions; its failures say whether anything went out. */
const throughWebSessions = (account: string | undefined, request: Request) =>
  Effect.gen(function* sending() {
    const input: JsonInput = {
      method: request.method,
      path: `${API_PATH}${request.path}`,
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
        {
          reads: request.method === "GET",
          timeout: SESSION_TIMEOUT_MS + 5000,
        }
      )
    );
  });

/** A write the person approved, as approvedJson built it: web-sessions sends it once. */
const approvedThroughWebSessions = (intent: ApprovedJsonIntent) =>
  answered(intent.request.account, intent.request.method, asvzKit.json(intent));

/** The signed-in door: each request through web-sessions. */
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
                  reason:
                    "no ASVZ account is signed in: the person signs one in on connect's page",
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
