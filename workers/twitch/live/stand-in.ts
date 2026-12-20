// A stand-in for connect and for the Helix answers the twitch worker's events read, for the live
// proof of twitch::on-live and twitch::on-past-broadcast: it registers as `connect` on a scratch
// engine and answers what the worker asks. Never run it against an engine where the real connect
// runs. A made-up person follows five made-up channels; no real account, channel or key. Twitch is
// changed by lines on stdin, each with its own time so a replay gives the same answers:
//   `live <channel 0-4> <stream id> <started at ms>`   a followed channel goes live
//   `end <stream id> <video id> <ended at ms>`          its stream ends, kept as a past broadcast
import { createInterface } from "node:readline";

import { registerWorker } from "iii-sdk";

/** The account's label in connect, and who it signed in as at Twitch: never in an event. */
const LABEL = "main";
const VIEWER = { id: "900000001", name: "quiet_viewer" };

const SCOPES = ["user:read:follows", "user:read:subscriptions"];

const channels = ["one", "two", "three", "four", "five"].map((name, index) => ({
  broadcaster_id: String(100_000_001 + index),
  broadcaster_login: `chan_${name}`,
  broadcaster_name: `Chan ${name}`,
  followed_at: `2026-0${index + 1}-01T10:00:00Z`,
}));

interface Live {
  readonly id: string;
  readonly channel: (typeof channels)[number];
  readonly startedAt: number;
}

const live = new Map<string, Live>();
const videos: Record<string, string | number | null>[] = [];
let walks = 0;

const HOUR_MS = 3_600_000;

const streamOf = ({ channel, id, startedAt }: Live) => ({
  game_id: "1",
  game_name: "Just Chatting",
  id,
  is_mature: false,
  language: "en",
  started_at: new Date(startedAt).toISOString(),
  tag_ids: [],
  tags: ["English"],
  thumbnail_url: `https://static-cdn.jtvnw.net/previews-ttv/live_user_${channel.broadcaster_login}-{width}x{height}.jpg`,
  title: `${channel.broadcaster_name} live`,
  type: "live",
  user_id: channel.broadcaster_id,
  user_login: channel.broadcaster_login,
  user_name: channel.broadcaster_name,
  viewer_count: 10,
});

// A past broadcast as Helix lists it: dated from when it started, an hour long, ending at `endedAt`.
const pastBroadcastOf = (stream: Live, videoId: string, endedAt: number) => {
  const published = new Date(endedAt - HOUR_MS).toISOString();
  return {
    created_at: published,
    description: "",
    duration: "1h0m0s",
    id: videoId,
    language: "en",
    muted_segments: null,
    published_at: published,
    stream_id: stream.id,
    thumbnail_url: `https://static-cdn.jtvnw.net/cf_vods/x/${videoId}/thumb/index-0000000000-%{width}x%{height}.jpg`,
    title: `Past broadcast of ${stream.channel.broadcaster_name}`,
    type: "archive",
    url: `https://www.twitch.tv/videos/${videoId}`,
    user_id: stream.channel.broadcaster_id,
    user_login: stream.channel.broadcaster_login,
    user_name: stream.channel.broadcaster_name,
    view_count: 5,
    viewable: "public",
  };
};

const change = (line: string) => {
  const [verb, first, second, at] = line.trim().split(/\s+/u);
  const when = Number(at);
  if (first === undefined || second === undefined || !Number.isFinite(when)) {
    return;
  }
  if (verb === "live") {
    const channel = channels[Number(first)];
    if (channel !== undefined) {
      live.set(second, { channel, id: second, startedAt: when });
      console.log(`changed live ${channel.broadcaster_login} ${second}`);
    }
    return;
  }
  const stream = live.get(first);
  if (verb === "end" && stream !== undefined) {
    live.delete(first);
    videos.unshift(pastBroadcastOf(stream, second, when));
    console.log(`changed end ${first} as ${second}`);
  }
};

createInterface({ input: process.stdin }).on("line", change);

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
    account: input.account ?? LABEL,
    connected_at: "2026-01-01T00:00:00.000Z",
    default: input.account === undefined,
    identity: VIEWER,
    labels: [],
    scopes: SCOPES,
    service: input.service,
    services: [input.service],
    sign_in_url: `http://127.0.0.1/connect/start?service=${input.service}`,
    status: "connected",
  }),
  { description: "Stand-in: one connected Twitch account, main." }
);

const answer = <Body>(
  input: { account?: string },
  status: number,
  body: Body
) => ({
  account: input.account ?? LABEL,
  body,
  content_type: "application/json",
  headers: {},
  labels: [],
  status,
});

iii.registerFunction(
  "connect::request",
  // oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
  async (input: {
    account?: string;
    path: string;
    query?: Record<string, string>;
  }) => {
    const query = input.query ?? {};
    if (query.user_id === undefined) {
      return answer(input, 400, { error: "Bad Request", message: "user_id" });
    }
    if (input.path === "/helix/channels/followed") {
      return answer(input, 200, {
        data: channels.toReversed(),
        pagination: {},
        total: channels.length,
      });
    }
    if (input.path === "/helix/streams/followed") {
      walks += 1;
      const streams = [...live.values()].map(streamOf);
      console.log(`walk ${walks}: ${streams.length} live`);
      return answer(input, 200, { data: streams, pagination: {} });
    }
    if (input.path === "/helix/videos") {
      const type = query.type ?? "all";
      return answer(input, 200, {
        data: videos.filter(
          (video) =>
            video.user_id === query.user_id &&
            (type === "all" || video.type === type)
        ),
        pagination: {},
      });
    }
    return answer(input, 404, {
      error: "Not Found",
      message: "not in the stand-in",
    });
  },
  { description: "Stand-in: Helix's followed channels, streams and videos." }
);
