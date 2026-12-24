// A stand-in Twitch: Helix's answers as its reference documents them, for a made-up person
// following three made-up channels. No real account, channel or key.
import { getAccount, request as connectRequest } from "connect/contracts";
import { withConnect } from "connect/testing";
import type {
  Answer,
  ConnectFailure,
  Sent,
  StandInOptions,
} from "connect/testing";
import { Effect, Layer } from "effect";
import type { Schema } from "effect";
import { implement, serve } from "iii-effect";
import type { Implementation } from "iii-effect";
import { GateStandIn } from "person-approval/testing";
import { withWatching } from "watching/testing";

import {
  accountLive,
  setChatColorLive,
  setProfileLive,
} from "../src/account.ts";
import { functionsLive } from "../src/functions.ts";
import { forgetPace } from "../src/pace.ts";
import { refusingLive, refusingWritesLive } from "../src/refusals.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";
import { sendsLive, socialLive } from "../src/social.ts";
import { watchingLive } from "../src/watching.ts";

export const VIEWER = "1000";

/** Every scope the worker asks for, as a full sign-in grants them. */
export const SCOPES = [
  "user:read:follows",
  "user:read:subscriptions",
  "user:write:chat",
  "clips:edit",
  "user:manage:blocked_users",
  "user:manage:chat_color",
  "user:read:emotes",
  "user:edit",
];

export const SETTINGS: Settings = {
  check_paid_subscriptions: true,
  concurrent_requests: 4,
  event_attempts: 3,
  events_account: "",
  events_due_limit: 1000,
  events_poll_minutes: 5,
  events_raises_per_look: 25,
  pace_ms: 0,
  release_cache_seconds: 0,
  release_most_channels: 100,
  release_video_types: ["archive", "highlight", "upload"],
  release_videos_per_channel: 20,
};

export const alpha = {
  broadcaster_id: "11",
  broadcaster_login: "alpha",
  broadcaster_name: "Alpha",
  followed_at: "2026-12-01T10:00:00Z",
};
export const beta = {
  broadcaster_id: "22",
  broadcaster_login: "beta",
  broadcaster_name: "Beta",
  followed_at: "2026-11-01T10:00:00Z",
};
export const gamma = {
  broadcaster_id: "33",
  broadcaster_login: "gamma",
  broadcaster_name: "Gamma",
  followed_at: "2026-10-01T10:00:00Z",
};

export type Followed = typeof alpha;

export const followed: readonly Followed[] = [alpha, beta, gamma];

export const stream = (
  id: string,
  channel: Followed,
  started_at = "2026-12-11T18:00:00Z"
) => ({
  game_id: "1",
  game_name: "Just Chatting",
  id,
  is_mature: false,
  language: "en",
  started_at,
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

export const video = (
  id: string,
  channel: Followed,
  published_at: string,
  extra: { type?: string; stream_id?: string | null; duration?: string } = {}
) => {
  const type = extra.type ?? "archive";
  // Helix gives every past broadcast the id of the stream it was; others have none.
  const fromStream = type === "archive" ? `stream-${id}` : null;
  return {
    created_at: published_at,
    description: "",
    duration: extra.duration ?? "1h2m3s",
    id,
    language: "en",
    muted_segments: null,
    published_at,
    stream_id: extra.stream_id === undefined ? fromStream : extra.stream_id,
    thumbnail_url: `https://static-cdn.jtvnw.net/cf_vods/x/${id}/thumb/index-0000000000-%{width}x%{height}.jpg`,
    title: `Video ${id}`,
    type,
    url: `https://www.twitch.tv/videos/${id}`,
    user_id: channel.broadcaster_id,
    user_login: channel.broadcaster_login,
    user_name: channel.broadcaster_name,
    view_count: 5,
    viewable: "public",
  };
};

export const ok = (body: Schema.Json): Answer => ({ body, status: 200 });

export const refused = (status: number, message: string): Answer => ({
  body: { error: "Error", message, status },
  status,
});

/**
 * approval-gate with receipts, standing in: `gate.allow(spec, input, "s_1")` is the test's person
 * allowing exactly that call. The worker's functions spend its receipts (person-approval).
 */
export const gate = new GateStandIn();

/** A call as the agent harness makes it for a session, after the gate held it. */
export const fromSession = { metadata: { __harness_session: "s_1" } };

// oxlint-disable-next-line typescript/no-explicit-any -- stand-ins of any contract
type Served = Implementation<any, any, any, never>;

const replaced = <T extends { readonly spec: { readonly id: string } }>(
  own: readonly T[],
  extra: readonly T[]
) => {
  const ids = new Set(extra.map(({ spec }) => spec.id));
  return [...own.filter(({ spec }) => !ids.has(spec.id)), ...extra];
};

/**
 * Every function of the worker, with settings, behind a stand-in connect. The account is the
 * made-up viewer, with every scope granted unless `scopes` says otherwise. A function in `extra`
 * takes the place of the worker's own of the same id. The stand-in is built again for each
 * `run`, state included: what has to remember goes in one `run`. Like a worker just started, it
 * has sent nothing yet.
 */
export const twitch = (
  answer: (sent: Sent) => Answer | ConnectFailure,
  options: {
    settings?: Partial<Settings>;
    scopes?: readonly string[];
    extra?: readonly Served[];
  } & Pick<StandInOptions, "intercept" | "onEvent"> = {}
) => {
  forgetPace();
  // What the in-memory engine takes from the test (intercept, onEvent), passed on as given.
  const { extra, scopes, settings: changed, ...engine } = options;
  return withConnect(
    serve(
      ...replaced(
        [
          ...functionsLive,
          ...socialLive,
          ...sendsLive,
          ...refusingWritesLive,
          ...accountLive,
          setChatColorLive,
          setProfileLive,
          ...refusingLive,
          ...watchingLive,
          gate.consume,
        ],
        extra ?? []
      )
    ).pipe(Layer.provide(settings.of({ ...SETTINGS, ...changed }))),
    answer,
    {
      account: {
        identity: { id: VIEWER, name: "viewer" },
        scopes: scopes ?? SCOPES,
      },
      // A call made from the test stands for the agent harness releasing a held call.
      caller: { worker: "harness" },
      ...engine,
      service: service.service,
    }
  );
};

/** What withWatching serves with this worker's settings given: a provider, a check, a stand-in. */
type Provider = NonNullable<
  Parameters<
    typeof withWatching<Layer.Success<ReturnType<typeof settings.of>>>
  >[0]
>[number];

/** connect standing in as implementations on a test worker: `answer` for every request. */
export const connectStandIns = (
  answer: (sent: Sent) => Answer | ConnectFailure,
  sent: Sent[] = []
) =>
  [
    implement(connectRequest, (asked) => {
      sent.push(asked);
      const reply = answer(asked);
      return reply instanceof Error
        ? Effect.fail(reply)
        : Effect.succeed({
            account: asked.account ?? "work",
            body: reply.body,
            content_type: null,
            headers: reply.headers ?? {},
            labels: [],
            status: reply.status,
          });
    }),
    implement(getAccount, (input) =>
      Effect.succeed({
        account: input.account ?? "work",
        account_id: "00000000-0000-4000-8000-000000000001",
        connected_at: "2026-01-01T00:00:00.000Z",
        default: input.account === undefined,
        identity: { id: VIEWER, name: "viewer" },
        labels: [],
        scopes: SCOPES,
        service: input.service,
        services: [input.service],
        sign_in_url: `https://engine.example.com/connect/start?service=${input.service}`,
        status: "connected" as const,
      })
    ),
  ] as const;

/**
 * Twitch's providers behind the watching layer's own router (withWatching), with this worker's
 * settings, and connect standing in on the same test worker with `answer` for every request.
 * `sent` collects what was asked of Twitch.
 */
export const behindRouter = (
  answer: (sent: Sent) => Answer | ConnectFailure,
  changed: Partial<Settings> = {},
  sent: Sent[] = [],
  extra: readonly Provider[] = []
) => {
  forgetPace();
  return withWatching(
    [...watchingLive, ...extra, ...connectStandIns(answer, sent)],
    {},
    settings.of({ ...SETTINGS, ...changed })
  );
};
