// The Data API requests more than one function sends, each with its quota cost: a read 1 unit,
// a write 50, a search one of the searches a day.
// https://developers.google.com/youtube/v3/determine_quota_cost
//
// Every request is counted against the day's budget (budget.ts) before it is sent, and goes
// through connect's `connect::request` here rather than its kit's `send`, so a refusal keeps
// Google's reason code (`error.errors[].reason`): a spent quota or a rate limit is QuotaExceeded
// by that code, whatever its words. Google's words are never passed on: they may echo what the
// request carried.
import { request, ServiceUnavailable } from "connect/contracts";
import {
  refusalMeant,
  ServiceRefused,
  unansweredMeant,
  UnexpectedAnswer,
} from "connect/service";
import { Effect, Predicate } from "effect";
import type { Schema } from "effect";
import { call } from "iii-effect";

import { spend } from "./budget.ts";
import { NoChannel, QuotaExceeded } from "./errors.ts";
import { API, manage, service } from "./service.ts";
import {
  Channels,
  OwnChannels,
  emptyButNot,
  fifties,
  PlaylistItems,
  VideosRead,
} from "./shapes.ts";

type Query = Readonly<Record<string, string | number | boolean | undefined>>;

// Google's reason codes for a request refused for quota: https://developers.google.com/youtube/v3/docs/errors
const QUOTA_REASONS = new Set([
  "quotaExceeded",
  "rateLimitExceeded",
  "userRequestsExceedRateLimit",
]);

// The other reason codes a refusal keeps as its `code`, those the worker branches on: a token
// without the scope a request needs (src/failures.ts), as the Data API's own reason or as the
// ErrorInfo every Google API gives (https://google.aip.dev/193). Any other is `other`.
const KEPT_REASONS: ReadonlySet<string> = new Set([
  "insufficientPermissions",
  "ACCESS_TOKEN_SCOPE_INSUFFICIENT",
  // The API is switched off in the OAuth app's project.
  "SERVICE_DISABLED",
  "accessNotConfigured",
]);

const errorOf = (body: unknown) =>
  Predicate.hasProperty(body, "error") ? body.error : undefined;

/** Google's reason codes in a refusal, such as quotaExceeded: the Data API's and ErrorInfo's. */
const reasonsOf = (body: unknown): string[] => {
  const error = errorOf(body);
  return (["errors", "details"] as const).flatMap((field) => {
    const entries =
      Predicate.hasProperty(error, field) && Array.isArray(error[field])
        ? (error[field] as unknown[])
        : [];
    return entries.flatMap((each) =>
      Predicate.hasProperty(each, "reason") && typeof each.reason === "string"
        ? [each.reason]
        : []
    );
  });
};

const queryOf = (query: Query): Record<string, string> =>
  Object.fromEntries(
    Object.entries(query).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, String(value)]]
    )
  );

/** One request as the account through one of the worker's two services; the answer's body. */
const send = (
  through: typeof service,
  input: {
    readonly account: string | undefined;
    readonly method: "GET" | "POST" | "PUT" | "DELETE";
    readonly resource: string;
    readonly query: Query;
    readonly body?: unknown;
  }
) =>
  call(
    request,
    {
      ...(input.account === undefined ? {} : { account: input.account }),
      ...(input.body === undefined ? {} : { body: input.body }),
      method: input.method,
      path: `${API}/${input.resource}`,
      query: queryOf(input.query),
      service: through.id,
    },
    { reads: input.method === "GET" }
  ).pipe(
    Effect.catchTags({
      // Connect not answering is nothing a caller can fix, as in connect's kit.
      CallFailed: (failure) =>
        Effect.fail(
          new ServiceUnavailable({
            reason:
              input.method === "GET"
                ? `connect did not answer: ${failure.message}`
                : unansweredMeant(failure, input.method),
            service: through.id,
          })
        ),
      // A path connect refuses, or the service not being registered, is a fault in the worker.
      // Connect refuses this to a worker that may not send for the service, and this one is the
      // service's own: a fault, as in connect's kit.
      NotOwner: Effect.die,
      RequestRefused: Effect.die,
      UnknownService: Effect.die,
    }),
    Effect.flatMap((response) =>
      Effect.gen(function* answered() {
        if (response.status >= 200 && response.status < 300) {
          return response.body;
        }
        const reasons = reasonsOf(response.body);
        const quota = reasons.find((reason) => QUOTA_REASONS.has(reason));
        if (quota !== undefined) {
          return yield* new QuotaExceeded({
            code: quota,
            reason: "the day's quota is spent, or requests came too fast.",
          });
        }
        return yield* new ServiceRefused({
          code: reasons.find((reason) => KEPT_REASONS.has(reason)) ?? "other",
          reason: refusalMeant(through.service, response, input.method).reason,
          service: through.service.name,
          status: response.status,
        });
      })
    )
  );

/** One read, as the account, through the read-only service: 1 unit, or one search. */
export const read = <A>(
  account: string | undefined,
  resource: string,
  query: Query,
  schema: Schema.Codec<A, unknown>,
  counted: "units" | "searches" = "units",
  charged: Effect.Effect<void> = Effect.void
) =>
  spend(counted, 1).pipe(
    Effect.andThen(charged),
    Effect.andThen(send(service, { account, method: "GET", query, resource })),
    service.as(schema)
  );

/** One change, as the account, through YouTube (changes). 50 units. */
export const write = (
  account: string | undefined,
  method: "POST" | "PUT" | "DELETE",
  resource: string,
  query: Query,
  body?: unknown
) =>
  spend("units", 50).pipe(
    Effect.andThen(
      send(manage, {
        account,
        method,
        query,
        resource,
        ...(body === undefined ? {} : { body }),
      })
    )
  );

/**
 * An answer missing the part a read needs, or empty though it says it holds something: one that
 * could not be read, never "none".
 */
export const partial = (what: string) =>
  new UnexpectedAnswer({
    reason: `YouTube's answer for ${what} was empty though it said it held some.`,
    service: "youtube",
  });

/** Pass an answer on only when it is whole; else fail as one that could not be read. */
export const whole =
  (what: string) =>
  <A extends Parameters<typeof emptyButNot>[0]>(answer: A) =>
    emptyButNot(answer) ? Effect.fail(partial(what)) : Effect.succeed(answer);

/**
 * Length, live state and the rest of these videos, by id: 1 unit per 50. Unknown ids are left
 * out; an answer without its items, or empty though it says it holds some, fails.
 */
export const videosById = (
  account: string | undefined,
  ids: readonly string[],
  concurrency: number,
  /** Also when each stream or premiere started and ended: no more units. */
  live = false
) =>
  Effect.forEach(
    fifties([...new Set(ids)]),
    (group) =>
      read(
        account,
        "videos",
        {
          id: group.join(","),
          part: live
            ? "snippet,contentDetails,liveStreamingDetails"
            : "snippet,contentDetails",
        },
        VideosRead
      ).pipe(Effect.flatMap(whole("the videos' details"))),
    { concurrency }
  ).pipe(
    Effect.map(
      (pages) =>
        new Map(
          pages.flatMap((page) => page.items).map((video) => [video.id, video])
        )
    )
  );

/** One page of a playlist's entries. 1 unit. */
export const playlistItems = (
  account: string | undefined,
  playlistId: string,
  query: {
    maxResults: number;
    pageToken?: string | undefined;
    videoId?: string | undefined;
  }
) =>
  read(
    account,
    "playlistItems",
    { part: "snippet,contentDetails", playlistId, ...query },
    PlaylistItems
  );

export const MOST_PAGE = 50;
export const DEFAULT_LIMIT = 50;

interface Page<A> {
  readonly items: readonly A[];
  readonly nextPageToken?: string;
}

/**
 * Page through a listing from `start` until `most` items or the last page; each page is 1 unit.
 * Each page asks for no more than is still wanted, so `next` resumes exactly after the last item.
 */
export const upTo = <A, E, R>(
  most: number,
  start: string | undefined,
  page: (
    token: string | undefined,
    size: number
  ) => Effect.Effect<Page<A>, E, R>
) => {
  const step = (
    token: string | undefined,
    got: readonly A[],
    pages: number
  ): Effect.Effect<
    { items: readonly A[]; next: string | undefined; pages: number },
    E,
    R
  > =>
    page(token, Math.min(most - got.length, MOST_PAGE)).pipe(
      Effect.flatMap((answer) => {
        const items = [...got, ...answer.items];
        return items.length >= most || answer.nextPageToken === undefined
          ? Effect.succeed({
              items: items.slice(0, most),
              next: answer.nextPageToken,
              pages: pages + 1,
            })
          : step(answer.nextPageToken, items, pages + 1);
      })
    );
  return step(start, [], 0);
};

/** Like, dislike, or take the rating back (none); a like is what puts a video on Liked videos. 50 units. */
export const rate = (
  account: string | undefined,
  id: string,
  rating: "like" | "dislike" | "none"
) => write(account, "POST", "videos/rate", { id, rating });

const MY_CHANNEL = { mine: true, part: "id" };

/** Only a complete answer can rule an account out of discovery for an hour. */
export const checkChannel = (account: string, charged: Effect.Effect<void>) =>
  read(account, "channels", MY_CHANNEL, OwnChannels, "units", charged).pipe(
    Effect.flatMap(({ items, pageInfo }) => {
      if (items !== undefined && items.length > 0) {
        return Effect.succeed(true);
      }
      return pageInfo?.totalResults === 0 ||
        (items !== undefined && pageInfo?.totalResults === undefined)
        ? Effect.succeed(false)
        : Effect.fail(partial("the account's channel"));
    })
  );

/**
 * Fails, sending nothing more, when the Google account has no YouTube channel. YouTube may
 * answer a request about "mine" from such an account with a 401 (youtubeSignupRequired), which
 * connect would read as a broken sign-in for the whole Google account, Gmail and Drive included.
 * So every write but rating (which needs no channel), and every read of the account's own
 * lists, subscriptions and likes, looks first. 1 unit.
 */
export const requireChannel = (account: string | undefined) =>
  read(account, "channels", MY_CHANNEL, Channels).pipe(
    Effect.flatMap(({ items }) =>
      items.length > 0
        ? Effect.void
        : Effect.fail(new NoChannel(account === undefined ? {} : { account }))
    )
  );

/**
 * The name of the account a read goes through: the one named, or, for a call that named none,
 * the name of the default Google account connect uses. The layer tells answers apart by it.
 */
export const accountUsed = (account: string | undefined) =>
  account === undefined
    ? Effect.map(service.find(), (found) => found.account)
    : Effect.succeed(account);
