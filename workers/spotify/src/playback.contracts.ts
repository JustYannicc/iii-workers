/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Devices, playback and the queue. Spotify runs these on the person's Spotify Connect devices:
// every command needs Spotify Premium, and Spotify does not promise to apply two commands in the
// order they were sent, so read the playback after a change that matters.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { service } from "./service.ts";
import {
  ContextRef,
  Device,
  NonNegativeInt,
  optional,
  Playable,
  PlayableRef,
} from "./shapes.ts";

const { account, Failure } = service;

const deviceId = optional(
  Schema.NonEmptyString,
  "The id of the device to act on, from spotify::devices::list. The device that plays now unless given."
);

/** What a playback command returns: Spotify took it, and the device applies it a moment later. */
export const Accepted = Schema.Struct({
  accepted: Schema.Literal(true).annotate({
    description:
      "Spotify took the command. The device applies it a moment later; spotify::playback::get shows the result.",
  }),
});

export const Repeat = Schema.Literals(["off", "track", "context"]).annotate({
  description:
    "off; track repeats the one playing; context repeats the album or playlist.",
});

/** What plays and how, on which device. */
export const Playback = Schema.Struct({
  context: Schema.NullOr(
    Schema.Struct({
      type: Schema.String.annotate({
        description: "Such as album, artist, playlist.",
      }),
      uri: Schema.String,
    })
  ).annotate({
    description:
      "The album, playlist or artist it plays from; null for single tracks or a source Spotify does not name.",
  }),
  device: Device,
  is_playing: Schema.Boolean,
  item: Schema.NullOr(Playable).annotate({
    description:
      "The track or episode, null while Spotify has none to show (an ad, or between items).",
  }),
  progress_ms: Schema.NullOr(Schema.Int),
  repeat: Repeat,
  shuffle: Schema.Boolean,
});
export type Playback = typeof Playback.Type;

export const listDevices = defineFunction({
  title: "List devices",
  description:
    "Lists the Spotify Connect devices of a Spotify account that Spotify can reach now: phones, computers, speakers, TVs. Some device models are never listed.",
  error: Failure,
  id: "spotify::devices::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ devices: Schema.Array(Device) }),
  readOnly: true,
});

export const getPlayback = defineFunction({
  title: "Show what's playing",
  description:
    "Reads what a Spotify account plays now, on which device, and whether shuffle and repeat are on. playback is null when nothing is playing or paused on any device.",
  error: Failure,
  id: "spotify::playback::get",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ playback: Schema.NullOr(Playback) }),
  readOnly: true,
});

export const play = defineFunction({
  title: "Play something",
  description:
    "Starts playback of an album, playlist or artist (context_uri) or of a list of tracks (uris), or resumes what was paused when neither is given. With device_id it plays there and that device becomes the active one.",
  error: Failure,
  id: "spotify::playback::play",
  input: takesOnly(
    Schema.Struct({
      account,
      context_uri: optional(
        ContextRef,
        "The album, playlist or artist to play, as a URI or link."
      ),
      device_id: deviceId,
      offset: optional(
        Schema.Union([
          Schema.Struct({
            position: NonNegativeInt,
          }),
          Schema.Struct({ uri: PlayableRef }),
        ]),
        "Where in the album or playlist to start: { position } counting from 0, or { uri } of one of its tracks. Spotify refuses it for an artist or show."
      ),
      position_ms: optional(
        NonNegativeInt,
        "Where in the first item to start, in milliseconds."
      ),
      uris: optional(
        Schema.Array(PlayableRef).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(100)
        ),
        "Tracks or episodes to play, in order, instead of a context."
      ),
    })
  ).check(
    Schema.makeFilter((input: { context_uri?: string; uris?: unknown }) =>
      input.context_uri !== undefined && input.uris !== undefined
        ? "give context_uri or uris, not both"
        : true
    )
  ),
  onBehalf: "nobody_else",
  output: Accepted,
});

export const pause = defineFunction({
  title: "Pause",
  description: "Pauses playback.",
  error: Failure,
  id: "spotify::playback::pause",
  input: takesOnly(Schema.Struct({ account, device_id: deviceId })),
  onBehalf: "nobody_else",
  output: Accepted,
});

export const next = defineFunction({
  title: "Skip to the next track",
  description: "Skips to the next item in the queue.",
  error: Failure,
  id: "spotify::playback::next",
  input: takesOnly(Schema.Struct({ account, device_id: deviceId })),
  onBehalf: "nobody_else",
  output: Accepted,
});

export const previous = defineFunction({
  title: "Go back a track",
  description: "Goes back to the previous item.",
  error: Failure,
  id: "spotify::playback::previous",
  input: takesOnly(Schema.Struct({ account, device_id: deviceId })),
  onBehalf: "nobody_else",
  output: Accepted,
});

export const seek = defineFunction({
  title: "Jump to a place in the track",
  description:
    "Jumps to a place in the track or episode that plays. Past its end, Spotify goes on to the next one.",
  error: Failure,
  id: "spotify::playback::seek",
  input: takesOnly(
    Schema.Struct({
      account,
      device_id: deviceId,
      position_ms: NonNegativeInt.annotate({
        description:
          "Where to, in milliseconds from its start. To skip ahead or back, add to or take from progress_ms of spotify::playback::get.",
      }),
    })
  ),
  onBehalf: "nobody_else",
  output: Accepted,
});

export const shuffle = defineFunction({
  title: "Turn shuffle on or off",
  description: "Turns shuffle on or off.",
  error: Failure,
  id: "spotify::playback::shuffle",
  input: takesOnly(
    Schema.Struct({
      account,
      device_id: deviceId,
      on: Schema.Boolean,
    })
  ),
  onBehalf: "nobody_else",
  output: Accepted,
});

export const repeat = defineFunction({
  title: "Set repeat",
  description:
    "Sets repeat: off, the track playing, or the whole album or playlist.",
  error: Failure,
  id: "spotify::playback::repeat",
  input: takesOnly(
    Schema.Struct({ account, device_id: deviceId, mode: Repeat })
  ),
  onBehalf: "nobody_else",
  output: Accepted,
});

export const volume = defineFunction({
  title: "Set the volume",
  description:
    "Sets a device's volume. Some devices do not allow it (supports_volume is false in spotify::devices::list).",
  error: Failure,
  id: "spotify::playback::volume",
  input: takesOnly(
    Schema.Struct({
      account,
      device_id: deviceId,
      percent: Schema.Int.check(
        Schema.isBetween({ maximum: 100, minimum: 0 })
      ).annotate({ description: "0 to 100." }),
    })
  ),
  onBehalf: "nobody_else",
  output: Accepted,
});

export const transfer = defineFunction({
  title: "Play on another device",
  description:
    "Moves playback to another device. It keeps playing or stays paused as it was, unless play says otherwise.",
  error: Failure,
  id: "spotify::playback::transfer",
  input: takesOnly(
    Schema.Struct({
      account,
      device_id: Schema.NonEmptyString.annotate({
        description: "The device to move to, from spotify::devices::list.",
      }),
      play: optional(
        Schema.Boolean,
        "true starts playing on the new device; false or left out keeps the state it was in."
      ),
    })
  ),
  onBehalf: "nobody_else",
  output: Accepted,
});

export const getQueue = defineFunction({
  title: "Show the queue",
  description:
    "Reads a Spotify account's queue: what plays now and what comes next.",
  error: Failure,
  id: "spotify::queue::get",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    currently_playing: Schema.NullOr(Playable),
    left_out: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description:
        "How many entries Spotify gave as null in the upcoming queue.",
    }),
    missing_positions: Schema.Array(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
    ).annotate({
      description:
        "The positions of those gaps in Spotify's original queue, starting at 0 for the next item to play.",
    }),
    queue: Schema.Array(Playable),
  }),
  readOnly: true,
});

export const addToQueue = defineFunction({
  title: "Add to the queue",
  description:
    "Adds a track or an episode to the queue, to play after what is already queued and before the album or playlist goes on.",
  error: Failure,
  id: "spotify::queue::add",
  input: takesOnly(
    Schema.Struct({ account, device_id: deviceId, uri: PlayableRef })
  ),
  onBehalf: "nobody_else",
  output: Accepted,
});
