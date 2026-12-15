// What the watching layer hears when YouTube or connect fails: connect's failures become
// ServiceFailed through the layer's own mapping, with the sign-in link where only the person can
// fix it. And the capabilities no route of this worker reaches (NotOffered, with the route
// that reaches them), and what YouTube itself does not do (NotPossible).
import { Effect, Option } from "effect";
import { EvlogLogger } from "iii-effect";
import {
  NotOffered,
  NotPossible,
  providerFailures,
  ServiceFailed,
} from "watching/backend";

import type { NoChannel, QuotaBudgetSpent, QuotaExceeded } from "./errors.ts";
import { service } from "./service.ts";

/** Any failure of connect's kit, the same for both of this worker's services. */
export type KitFailure = typeof service.Failure.Type;

export { NoChannel, QuotaBudgetSpent, QuotaExceeded } from "./errors.ts";

/** A bad cursor: one this worker did not give, or one too old to read. */
export const badCursor = (reason: string) =>
  new ServiceFailed({ code: "bad_cursor", reason, service: "youtube" });

// Google's reason codes for a token that lacks a scope the request needs: the Data API's own
// (https://developers.google.com/youtube/v3/docs/errors) and ErrorInfo's
// (https://docs.cloud.google.com/docs/authentication/troubleshoot-adc).
const MISSING_SCOPE: ReadonlySet<string | undefined> = new Set([
  "insufficientPermissions",
  "ACCESS_TOKEN_SCOPE_INSUFFICIENT",
]);

/** Nothing of that id is the person's: the same failure YouTube's own 404 becomes. */
export const notFound = (reason: string) =>
  new ServiceFailed({ code: "not_found", reason, service: "youtube" });

/** The account's sign-in link, from connect; none when connect does not say. */
const signInOf = (account: string | undefined) =>
  service.find(account).pipe(
    Effect.map(({ sign_in_url }) => sign_in_url),
    Effect.option,
    Effect.map(Option.getOrUndefined)
  );

/** One of this worker's own failures under the code the watching layer hears. */
const owned = (code: string, reason: string) =>
  Effect.fail(new ServiceFailed({ code, reason, service: "youtube" }));

/**
 * Run a provider's requests and fail as the watching layer expects: the layer's own mapping of
 * connect's failures (`providerFailures`), after this service's own codes: `no_channel` (the
 * account has no YouTube channel), `quota_exceeded` (YouTube refused for its quota or a rate
 * limit, by Google's reason code), `quota_budget_spent` (this engine's budget for the day is
 * spent; nothing was sent), and `sign_in_required` with the link when a token lacks the scope a
 * change needs.
 */
export const forLayer =
  (account: string | undefined) =>
  <A, R>(
    effect: Effect.Effect<
      A,
      | KitFailure
      | NoChannel
      | QuotaExceeded
      | QuotaBudgetSpent
      | ServiceFailed
      | NotOffered
      | NotPossible,
      R
    >
  ) =>
    effect.pipe(
      Effect.catchTags({
        NoChannel: ({ message }) => owned("no_channel", message),
        QuotaBudgetSpent: ({ message }) => owned("quota_budget_spent", message),
        QuotaExceeded: ({ message }) => owned("quota_exceeded", message),
      }),
      Effect.catchIf(
        (failure) =>
          failure._tag === "ServiceRefused" && MISSING_SCOPE.has(failure.code),
        (failure) =>
          signInOf(account).pipe(
            Effect.flatMap((url) =>
              Effect.fail(
                new ServiceFailed({
                  code: "sign_in_required",
                  reason: `${failure.message} Sign in again with YouTube and YouTube (changes) turned on.`,
                  service: "youtube",
                  ...(url === undefined ? {} : { sign_in_url: url }),
                })
              )
            )
          )
      ),
      providerFailures("youtube")
    );

// The route that reaches what the Data API stopped giving: YouTube's own pages, signed in as
// the person, which call youtubei/v1/browse (Watch Later, history) and youtubei/v1/player
// (where a video was left).
export const WEB_SESSION =
  "the signed-in web sessions route: YouTube's own pages, signed in as the person, which call youtubei/v1/browse for Watch Later and history.";

export interface Refusal {
  readonly capability: string;
  readonly reason: string;
  readonly route: string;
}

export const ON_ANOTHER_ROUTE = {
  history: {
    capability: "reading the watch history",
    reason:
      "YouTube's Data API stopped returning the watch history (playlist HL) in September 2016, and has nothing else for it.",
    route: WEB_SESSION,
  },
  progress: {
    capability: "reading where a video was left",
    reason: "YouTube's Data API has no resume position.",
    route: WEB_SESSION,
  },
  removeFromHistory: {
    capability: "removing a video from the watch history",
    reason: "YouTube's Data API cannot read or change the watch history.",
    route: WEB_SESSION,
  },
  setProgress: {
    capability: "setting where a video was left",
    reason:
      "YouTube's Data API has no resume position; only playing the video in YouTube moves it.",
    route: WEB_SESSION,
  },
  watchLater: {
    capability: "Watch Later",
    reason:
      "YouTube's Data API stopped returning and changing Watch Later (playlist WL) in 2016 and 2020.",
    route: WEB_SESSION,
  },
} as const satisfies Record<string, Refusal>;

/** What YouTube itself does not do, in its app or its API: no route will. */
export const IMPOSSIBLE = {
  addToHistory: {
    capability: "adding a video to the watch history",
    reason:
      "YouTube puts a video on the history when it is played, and has no other way to.",
  },
  like: {
    capability: "liking a video, or taking a like back, through Liked videos",
    reason:
      "A like is an opinion in the person's name that others are shown: it is youtube::videos::rate, which runs only on the person's approval of exactly that rating.",
  },
  watched: {
    capability: "marking a video watched or not watched",
    reason:
      "YouTube has no such switch: a video counts as watched once it is played, and the only undo is removing it from the history (youtube::history::remove).",
  },
} as const satisfies Record<string, Omit<Refusal, "route">>;

/** Fail with NotPossible for what YouTube itself does not do, saying so on the wide event. */
export const impossible = (what: Omit<Refusal, "route">) =>
  Effect.gen(function* refusing() {
    const log = yield* EvlogLogger;
    log.set({ youtube: { not_possible: what.capability } });
    return yield* Effect.fail(new NotPossible({ ...what, service: "youtube" }));
  });

/** NotOffered for a capability only another route reaches, built from what is refused and nothing else. */
export const notOffered = (refusal: Refusal) =>
  new NotOffered({ ...refusal, service: "youtube" });

/** Fail with NotOffered for a capability only another route reaches, saying so on the wide event. */
export const refuse = (refusal: Refusal) =>
  Effect.gen(function* refusing() {
    const log = yield* EvlogLogger;
    log.set({ youtube: { refused: refusal.capability } });
    return yield* Effect.fail(
      new NotOffered({ ...refusal, service: "youtube" })
    );
  });
