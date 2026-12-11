// Playing things on the person's players through their server, recordings, and what Plex's apps
// do that this worker does not reach yet: each of those still has a function, which refuses with
// NotOffered naming why and the route planned.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { NotOffered } from "watching/backend";

import { server } from "./service.ts";

const { account, Failure } = server;

const PlexId = Schema.String.check(Schema.isPattern(/^[0-9]{1,20}$/u)).annotate(
  { description: "A Plex item's id on the server (its ratingKey)." }
);

const PlayerId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9._-]{1,128}$/u)
).annotate({ description: "The player's id from plex::players::list." });

export const Player = Schema.Struct({
  id: PlayerId,
  name: Schema.String,
  product: Schema.optionalKey(Schema.String),
});

export const listPlayers = defineFunction({
  description:
    "The Plex players the person's server can reach and control now: TVs, phones, Plex apps.",
  error: Failure,
  id: "plex::players::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ players: Schema.Array(Player) }),
  readOnly: true,
});

export const controlPlayback = defineFunction({
  description:
    "Pauses, resumes, stops or skips what a player plays, through the person's server.",
  error: Failure,
  id: "plex::playback::control",
  input: Schema.Struct({
    account,
    action: Schema.Literals([
      "play",
      "pause",
      "stop",
      "skip-next",
      "skip-previous",
    ]),
    player: PlayerId,
  }),
  output: Schema.Struct({}),
});

export const seekPlayback = defineFunction({
  description:
    "Moves what a player plays to a position, through the person's server.",
  error: Failure,
  id: "plex::playback::seek",
  input: Schema.Struct({
    account,
    player: PlayerId,
    position_seconds: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  output: Schema.Struct({}),
});

export const castItem = defineFunction({
  description:
    "Starts an item from the person's server on one of their players. Not reached yet: fails with NotOffered.",
  error: Schema.Union([NotOffered, Failure]),
  id: "plex::playback::cast",
  input: Schema.Struct({
    account,
    item_id: PlexId,
    player: PlayerId,
    position_seconds: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
    ),
  }),
  output: Schema.Struct({}),
});

export const Recording = Schema.Struct({
  id: Schema.String,
  kind: Schema.String.annotate({
    description: "What is recorded: a show, a single airing, a film.",
  }),
  title: Schema.String,
});

export const listRecordings = defineFunction({
  description:
    "What the person's server is set to record from live TV (its DVR schedule).",
  error: Failure,
  id: "plex::recordings::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ recordings: Schema.Array(Recording) }),
  readOnly: true,
});

const Refusal = Schema.Union([NotOffered, Failure]);

export const download = defineFunction({
  description:
    "Downloads an item's file from the person's server, as Plex's apps do for offline viewing. Not reached yet: fails with NotOffered.",
  error: Refusal,
  id: "plex::items::download",
  input: Schema.Struct({ account, id: PlexId }),
  output: Schema.Struct({
    bucket: Schema.String,
    key: Schema.String,
  }),
});

export const liveTvGuide = defineFunction({
  description:
    "What is on live TV now and next, from the server's tuner or Plex's free channels. Not reached yet: fails with NotOffered.",
  error: Refusal,
  id: "plex::live-tv::guide",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    airings: Schema.Array(
      Schema.Struct({
        channel: Schema.String,
        ends_at: Schema.String,
        starts_at: Schema.String,
        title: Schema.String,
      })
    ),
  }),
  readOnly: true,
});

export const scheduleRecording = defineFunction({
  description:
    "Sets the server to record a show or an airing from live TV. Not reached yet: fails with NotOffered.",
  error: Refusal,
  id: "plex::recordings::schedule",
  input: Schema.Struct({
    account,
    airing: Schema.NonEmptyString.annotate({
      description: "The airing's id from plex::live-tv::guide.",
    }),
    whole_show: Schema.Boolean,
  }),
  output: Schema.Struct({ id: Schema.String }),
});

export const shareLibrary = defineFunction({
  description:
    "Shares libraries of the person's server with another Plex user, as Plex's apps do. Not reached yet: fails with NotOffered.",
  error: Refusal,
  id: "plex::libraries::share",
  input: Schema.Struct({
    account,
    libraries: Schema.Array(Schema.String).check(Schema.isMinLength(1)),
    with: Schema.NonEmptyString.annotate({
      description: "The Plex user's name or email to share with.",
    }),
  }),
  output: Schema.Struct({}),
});
