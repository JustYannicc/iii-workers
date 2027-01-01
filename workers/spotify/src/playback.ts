import { given } from "connect/service";
import type { ServiceCall } from "connect/service";
// Devices, playback and the queue. Spotify answers a command with 204 and nothing else: it took
// the command, and the device applies it a moment later.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  addToQueue,
  getPlayback,
  getQueue,
  listDevices,
  next,
  pause,
  play,
  Repeat,
  previous,
  repeat,
  seek,
  shuffle,
  transfer,
  volume,
} from "./playback.contracts.ts";
import { service } from "./service.ts";
import { Device, Playable, TRACKS_AND_EPISODES, uriOf } from "./shapes.ts";

const ACCEPTED = { accepted: true } as const;

/** One playback command, logged with what it was and on which device. */
const command = (
  name: string,
  device: string | undefined,
  input: Omit<ServiceCall, "path"> & { readonly path: `/v1/me/player${string}` }
) =>
  Effect.gen(function* playbackCommand() {
    const log = yield* EvlogLogger;
    log.set({ spotify: { command: name, device: device ?? "active" } });
    yield* service.send(input);
    return ACCEPTED;
  });

const DevicesAnswer = Schema.Struct({ devices: Schema.Array(Device) });

export const listDevicesLive = implement(listDevices, ({ account }) =>
  Effect.gen(function* listDevicesHandler() {
    const log = yield* EvlogLogger;
    const found = yield* service
      .send({ account, method: "GET", path: "/v1/me/player/devices" })
      .pipe(service.as(DevicesAnswer));
    log.set({ spotify: { devices: found.devices.length } });
    return found;
  })
);

// What Spotify answers about playback; null (204) when nothing is playing or paused anywhere.
const PlaybackAnswer = Schema.NullOr(
  Schema.Struct({
    context: Schema.optionalKey(
      Schema.NullOr(Schema.Struct({ type: Schema.String, uri: Schema.String }))
    ),
    device: Device,
    is_playing: Schema.Boolean,
    item: Schema.optionalKey(Schema.NullOr(Playable)),
    progress_ms: Schema.optionalKey(Schema.NullOr(Schema.Int)),
    repeat_state: Repeat,
    shuffle_state: Schema.Boolean,
  })
);

export const getPlaybackLive = implement(getPlayback, ({ account }) =>
  Effect.gen(function* getPlaybackHandler() {
    const log = yield* EvlogLogger;
    const now = yield* service
      .send({
        account,
        method: "GET",
        path: "/v1/me/player",
        query: { additional_types: TRACKS_AND_EPISODES },
      })
      .pipe(service.as(PlaybackAnswer));
    log.set({
      spotify: {
        device: now?.device.name,
        playing: now?.is_playing ?? false,
      },
    });
    return {
      playback:
        now === null
          ? null
          : {
              context: now.context ?? null,
              device: now.device,
              is_playing: now.is_playing,
              item: now.item ?? null,
              progress_ms: now.progress_ms ?? null,
              repeat: now.repeat_state,
              shuffle: now.shuffle_state,
            },
    };
  })
);

export const playLive = implement(
  play,
  ({ account, context_uri, device_id, offset, position_ms, uris }) => {
    const start =
      offset !== undefined && "uri" in offset
        ? { uri: uriOf(offset.uri) }
        : offset;
    const body = given({
      context_uri: context_uri === undefined ? undefined : uriOf(context_uri),
      offset: start,
      position_ms,
      uris: uris?.map(uriOf),
    });
    return command("play", device_id, {
      account,
      // Resuming sends no body at all: an empty one would start nothing new either way.
      ...(Object.keys(body).length === 0 ? {} : { body }),
      method: "PUT",
      path: "/v1/me/player/play",
      query: { device_id },
    });
  }
);

const onDevice =
  (name: string, method: "PUT" | "POST", path: `/v1/me/player${string}`) =>
  ({
    account,
    device_id,
  }: {
    readonly account?: string;
    readonly device_id?: string;
  }) =>
    command(name, device_id, {
      account,
      method,
      path,
      query: { device_id },
    });

export const pauseLive = implement(
  pause,
  onDevice("pause", "PUT", "/v1/me/player/pause")
);
export const nextLive = implement(
  next,
  onDevice("next", "POST", "/v1/me/player/next")
);
export const previousLive = implement(
  previous,
  onDevice("previous", "POST", "/v1/me/player/previous")
);

export const seekLive = implement(seek, ({ account, device_id, position_ms }) =>
  command("seek", device_id, {
    account,
    method: "PUT",
    path: "/v1/me/player/seek",
    query: { device_id, position_ms },
  })
);

export const shuffleLive = implement(shuffle, ({ account, device_id, on }) =>
  command("shuffle", device_id, {
    account,
    method: "PUT",
    path: "/v1/me/player/shuffle",
    query: { device_id, state: on },
  })
);

export const repeatLive = implement(repeat, ({ account, device_id, mode }) =>
  command("repeat", device_id, {
    account,
    method: "PUT",
    path: "/v1/me/player/repeat",
    query: { device_id, state: mode },
  })
);

export const volumeLive = implement(volume, ({ account, device_id, percent }) =>
  command("volume", device_id, {
    account,
    method: "PUT",
    path: "/v1/me/player/volume",
    query: { device_id, volume_percent: percent },
  })
);

export const transferLive = implement(
  transfer,
  ({ account, device_id, play: andPlay }) =>
    command("transfer", device_id, {
      account,
      body: given({ device_ids: [device_id], play: andPlay }),
      method: "PUT",
      path: "/v1/me/player",
    })
);

// The queue may name items Spotify cannot show; those are skipped.
const QueueAnswer = Schema.Struct({
  currently_playing: Schema.optionalKey(Schema.NullOr(Playable)),
  queue: Schema.Array(Schema.NullOr(Playable)),
});

export const getQueueLive = implement(getQueue, ({ account }) =>
  Effect.gen(function* getQueueHandler() {
    const log = yield* EvlogLogger;
    const found = yield* service
      .send({ account, method: "GET", path: "/v1/me/player/queue" })
      .pipe(service.as(QueueAnswer));
    const missing_positions: number[] = [];
    const queue: Playable[] = [];
    for (const [position, item] of found.queue.entries()) {
      if (item === null) {
        missing_positions.push(position);
      } else {
        queue.push(item);
      }
    }
    const left_out = missing_positions.length;
    log.set({ spotify: { left_out, queued: queue.length } });
    return {
      currently_playing: found.currently_playing ?? null,
      left_out,
      missing_positions,
      queue,
    };
  })
);

export const addToQueueLive = implement(
  addToQueue,
  ({ account, device_id, uri }) =>
    command("queue", device_id, {
      account,
      method: "POST",
      path: "/v1/me/player/queue",
      query: { device_id, uri: uriOf(uri) },
    })
);
