import assert from "node:assert/strict";

// Answers in the shapes YouTube's Data API documents, cut down to what the worker reads, with a
// few of the extra fields YouTube sends that it drops. And the worker on connect's stand-in.
import type { ServiceAccountRow } from "connect/contracts";
import type { Answer, Sent, StandInOptions } from "connect/testing";
import { withConnect } from "connect/testing";
import { Layer, Result } from "effect";
import { serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { GateStandIn } from "person-approval/testing";

import { functions, heldFunctions } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";

export const accountRow = (
  account: string,
  fields: Partial<ServiceAccountRow> = {}
): ServiceAccountRow => ({
  account,
  connected_at: "2026-01-01T00:00:00.000Z",
  default: account === "a",
  identity: { id: account, name: account },
  labels: [],
  scopes: [],
  service: "google",
  services: ["youtube"],
  sign_in_url: "sign-in",
  status: "connected",
  ...fields,
});

export const SETTINGS = {
  check_every_minutes: 60,
  concurrency: 4,
  daily_searches: 100,
  daily_units: 10_000,
  event_attempts: 3,
  look_share_percent: 50,
  most_due: 1000,
  raises_per_look: 25,
  releases_cache_minutes: 30,
  releases_most_channels: 100,
  search_results: 10,
  watch_accounts: [] as readonly string[],
};

/** The Data API resource a request is for: subscriptions, playlistItems, videos/rate… */
export const resourceOf = (sent: Sent) => sent.path.replace("/youtube/v3/", "");

/** Whether a request is the check that the account has a YouTube channel. */
const isChannelCheck = (sent: Sent) =>
  resourceOf(sent) === "channels" && sent.query?.mine === "true";

type Reply = Exclude<
  Parameters<typeof withConnect>[1],
  (sent: Sent) => unknown
>;

/**
 * The worker on connect's stand-in; `answer` routes by the request. The account has a YouTube
 * channel unless `channel` is false: the stand-in answers that check itself and keeps it in
 * `checks`, so `sent` holds the requests a function makes about the person's things.
 */
export const standIn = (
  answer: Parameters<typeof withConnect>[1],
  tuned: Partial<typeof SETTINGS> = {},
  {
    channel = true,
    gate = true,
    intercept,
    serve: more = Layer.empty,
  }: {
    readonly channel?: boolean;
    /** Whether approval-gate (with receipts) stands in; true unless given. */
    readonly gate?: boolean;
    /** What each call meets on the engine, as connect's stand-in takes it. */
    readonly intercept?: StandInOptions["intercept"];
    /** More functions served beside the worker's, such as an event's recorder. */
    readonly serve?: Layer.Layer<
      never,
      never,
      IIIWorker | Layer.Success<ReturnType<typeof settings.of>>
    >;
  } = {}
) => {
  const sent: Sent[] = [];
  const checks: Sent[] = [];
  const reply = (request: Sent): Reply => {
    if (isChannelCheck(request)) {
      checks.push(request);
      return { body: { items: channel ? [{ id: "UCme" }] : [] }, status: 200 };
    }
    sent.push(request);
    return typeof answer === "function" ? answer(request) : answer;
  };
  // approval-gate with receipts, standing in: a person's allow leaves one for exactly the
  // arguments of one call, as the gate keeps it.
  const approvals = new GateStandIn();
  const { run } = withConnect(
    Layer.mergeAll(
      functions,
      heldFunctions,
      gate ? serve(approvals.consume) : Layer.empty,
      more
    ).pipe(Layer.provide(settings.of({ ...SETTINGS, ...tuned }))),
    reply,
    // A call made from the test stands for the agent harness releasing a held call.
    {
      caller: { worker: "harness" },
      service: service.service,
      ...(intercept !== undefined && { intercept }),
    }
  );
  return { approvals, checks, run, sent };
};

export const ok = (body: unknown): Answer => ({ body, status: 200 });
export const noContent: Answer = { body: "", status: 204 };

const thumbnails = {
  default: {
    height: 90,
    url: "https://i.ytimg.com/vi/x/default.jpg",
    width: 120,
  },
  high: {
    height: 360,
    url: "https://i.ytimg.com/vi/x/hqdefault.jpg",
    width: 480,
  },
};

export const video = (
  id: string,
  given: { duration?: string; live?: string; published?: string } = {}
) => ({
  contentDetails: { definition: "hd", duration: given.duration ?? "PT4M13S" },
  etag: "e",
  id,
  kind: "youtube#video",
  snippet: {
    categoryId: "10",
    channelId: "UCchannel1",
    channelTitle: "A Channel",
    liveBroadcastContent: given.live ?? "none",
    publishedAt: given.published ?? "2026-12-01T10:00:00Z",
    thumbnails,
    title: `Video ${id}`,
  },
});

export const entry = (
  id: string,
  videoId: string | undefined,
  published = "2026-12-01T10:00:00Z",
  added = "2026-12-05T08:00:00Z"
) => ({
  contentDetails: {
    ...(videoId === undefined ? {} : { videoId }),
    videoPublishedAt: published,
  },
  id,
  kind: "youtube#playlistItem",
  snippet: {
    channelId: "UCowner",
    playlistId: "PL1",
    position: 0,
    publishedAt: added,
    resourceId: {
      kind: "youtube#video",
      ...(videoId === undefined ? {} : { videoId }),
    },
    thumbnails,
    title: videoId === undefined ? "Deleted video" : `Video ${videoId}`,
    videoOwnerChannelId: "UCchannel1",
    videoOwnerChannelTitle: "A Channel",
  },
});

export const playlist = (id: string, items = 3) => ({
  contentDetails: { itemCount: items },
  id,
  kind: "youtube#playlist",
  snippet: { description: "", title: `Playlist ${id}` },
  status: { privacyStatus: "private" },
});

export const subscription = (
  channel: string,
  title = `Channel ${channel}`
) => ({
  contentDetails: { activityType: "all", newItemCount: 0, totalItemCount: 12 },
  id: `sub-${channel}`,
  kind: "youtube#subscription",
  snippet: {
    channelId: "UCme",
    publishedAt: "2024-03-01T12:00:00Z",
    resourceId: { channelId: channel, kind: "youtube#channel" },
    thumbnails,
    title,
  },
});

export const page = <T>(items: readonly T[], nextPageToken?: string) => ({
  etag: "e",
  items,
  kind: "youtube#listResponse",
  pageInfo: { resultsPerPage: 50, totalResults: items.length },
  ...(nextPageToken === undefined ? {} : { nextPageToken }),
});

/** The success of a call, failing the test with what came back otherwise. */
export const success = <A, E>(result: Result.Result<A, E>): A => {
  assert.ok(Result.isSuccess(result), JSON.stringify(result));
  return result.success;
};

/** The failure of a call, failing the test with what came back otherwise. */
export const failure = <A, E>(result: Result.Result<A, E>): E => {
  assert.ok(Result.isFailure(result), JSON.stringify(result));
  return result.failure;
};
