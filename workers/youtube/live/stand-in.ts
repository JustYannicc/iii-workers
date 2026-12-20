// A stand-in for connect and for YouTube's Data API, for the live proof of youtube::on-upload and
// youtube::on-live: it registers as `connect` on a scratch engine and answers what the youtube
// worker asks, from two subscribed channels kept in memory. Never run it against an engine where
// the real connect runs. Channels change by lines on stdin, each with the time it happened, so the
// proof can replay them into a fresh stand-in after an engine restart:
// `upload <channel> <video> <iso time>`, `live <channel> <video> <iso time>`.
import { createInterface } from "node:readline";

import { registerWorker } from "iii-sdk";

interface Video {
  id: string;
  channel: string;
  published: string;
  live: "none" | "live";
}

const ACCOUNT = "home";
// The person's own: what an event must never carry.
const IDENTITY = { id: "google-id-4471", name: "person@example.com" };
const OWN_CHANNEL = "UCownchannel9";

// Each channel's uploads, newest first, as YouTube lists an uploads playlist.
const channels = new Map<string, Video[]>([
  [
    "UCalpha",
    ["a3", "a2", "a1"].map((id, at) => ({
      channel: "UCalpha",
      id,
      live: "none",
      published: `2026-11-0${3 - at}T10:00:00.000Z`,
    })),
  ],
  [
    "UCbeta",
    ["b2", "b1"].map((id, at) => ({
      channel: "UCbeta",
      id,
      live: "none",
      published: `2026-11-0${2 - at}T12:00:00.000Z`,
    })),
  ],
]);
const uploadsOf = (channel: string) => `UU${channel.slice(2)}`;
const channelOfUploads = (playlist: string) => `UC${playlist.slice(2)}`;

const change = (line: string) => {
  const [verb, channel, id, at] = line.trim().split(/\s+/u);
  const videos = channel === undefined ? undefined : channels.get(channel);
  if (
    (verb !== "upload" && verb !== "live") ||
    videos === undefined ||
    channel === undefined ||
    id === undefined ||
    at === undefined
  ) {
    return;
  }
  videos.unshift({
    channel,
    id,
    live: verb === "live" ? "live" : "none",
    published: at,
  });
  console.log(`changed ${verb} ${channel} ${id}`);
};

createInterface({ input: process.stdin }).on("line", change);

const thumbnails = {
  default: {
    height: 90,
    url: "https://i.ytimg.com/vi/x/default.jpg",
    width: 120,
  },
};
const titleOf = (channel: string) => `Channel ${channel.slice(2)}`;

const page = <T>(items: readonly T[]) => ({
  etag: "e",
  items,
  kind: "youtube#listResponse",
  pageInfo: { resultsPerPage: 50, totalResults: items.length },
});

const entryOf = (video: Video) => ({
  contentDetails: { videoId: video.id, videoPublishedAt: video.published },
  id: `pi-${video.id}`,
  kind: "youtube#playlistItem",
  snippet: {
    channelId: video.channel,
    playlistId: uploadsOf(video.channel),
    position: 0,
    publishedAt: video.published,
    resourceId: { kind: "youtube#video", videoId: video.id },
    thumbnails,
    title: `Video ${video.id}`,
    videoOwnerChannelId: video.channel,
    videoOwnerChannelTitle: titleOf(video.channel),
  },
});

const videoOf = (video: Video) => ({
  contentDetails: { duration: video.live === "live" ? "P0D" : "PT4M13S" },
  id: video.id,
  kind: "youtube#video",
  snippet: {
    channelId: video.channel,
    channelTitle: titleOf(video.channel),
    liveBroadcastContent: video.live,
    publishedAt: video.published,
    thumbnails,
    title: `Video ${video.id}`,
  },
  // A stream that started has a start time; a plain upload has none.
  liveStreamingDetails:
    video.live === "live" ? { actualStartTime: video.published } : {},
});

const ids = (query: Readonly<Record<string, string>> | undefined) =>
  (query?.id ?? "").split(",").filter((id) => id !== "");

/** The Data API's answer to one request, or null for one the stand-in does not serve. */
const answer = (
  resource: string,
  query: Readonly<Record<string, string>> | undefined
) => {
  if (resource === "channels" && query?.mine === "true") {
    return page([{ id: OWN_CHANNEL, kind: "youtube#channel" }]);
  }
  if (resource === "channels") {
    return page(
      ids(query).flatMap((id) =>
        channels.has(id)
          ? [
              {
                contentDetails: {
                  relatedPlaylists: { uploads: uploadsOf(id) },
                },
                id,
                kind: "youtube#channel",
              },
            ]
          : []
      )
    );
  }
  if (resource === "subscriptions") {
    return page(
      [...channels.keys()].map((channel) => ({
        id: `sub-${channel}`,
        kind: "youtube#subscription",
        snippet: {
          channelId: OWN_CHANNEL,
          publishedAt: "2024-03-01T12:00:00Z",
          resourceId: { channelId: channel, kind: "youtube#channel" },
          thumbnails,
          title: titleOf(channel),
        },
      }))
    );
  }
  if (resource === "playlistItems") {
    const videos = channels.get(channelOfUploads(query?.playlistId ?? ""));
    const most = Number(query?.maxResults ?? "50");
    return videos === undefined
      ? null
      : page(videos.slice(0, most).map(entryOf));
  }
  if (resource === "videos") {
    const wanted = new Set(ids(query));
    return page(
      [...channels.values()]
        .flat()
        .filter((video) => wanted.has(video.id))
        .map(videoOf)
    );
  }
  return null;
};

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to a scratch engine.");
}
const iii = registerWorker(url, { workerName: "connect" });

// Never stand in where a real connect serves: its accounts would be shadowed.
const listed: unknown = await iii.call({
  function_id: "engine::functions::list",
  payload: {},
});
if (JSON.stringify(listed).includes('"connect::request"')) {
  await iii.shutdown();
  throw new Error(
    "connect::request is already served on this engine: run the stand-in on a scratch engine."
  );
}

// oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
iii.registerFunction("connect::services::register", async () => ({}), {
  description: "Stand-in: accepts any service.",
});

iii.registerFunction(
  "connect::accounts::get",
  // oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
  async (input: { account?: string; service: string }) => ({
    account: input.account ?? ACCOUNT,
    connected_at: "2026-01-01T00:00:00.000Z",
    default: input.account === undefined,
    identity: IDENTITY,
    labels: [],
    scopes: [],
    service: "google",
    services: [input.service],
    sign_in_url: `http://127.0.0.1/connect/start?service=${input.service}`,
    status: "connected",
  }),
  { description: "Stand-in: one connected Google account, home." }
);

iii.registerFunction(
  "connect::request",
  // oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
  async (input: {
    account?: string;
    path: string;
    query?: Record<string, string>;
  }) => {
    const resource = input.path.replace("/youtube/v3/", "");
    const body = answer(resource, input.query);
    console.log(`request ${resource} ${body === null ? 404 : 200}`);
    return {
      account: input.account ?? ACCOUNT,
      body: body ?? {
        error: {
          code: 404,
          errors: [{ reason: "notFound" }],
          message: "not in the stand-in",
        },
      },
      content_type: "application/json",
      headers: {},
      labels: [],
      status: body === null ? 404 : 200,
    };
  },
  { description: "Stand-in: YouTube's Data API over two channels in memory." }
);
console.log("READY");
