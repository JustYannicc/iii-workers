/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Media: what is playing where, and playing something there. Sonos, Music Assistant, TVs and any
// other player the backend knows are the same kind of thing here.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import {
  BackendFailed,
  Failure,
  NotAllowed,
  NotFound,
  Refused,
  Sensitive,
  Unavailable,
} from "./errors.ts";
import { problems } from "./read.ts";
import { Found, HomeId, NextCursor, optional, paging } from "./shapes.ts";

const write = { facts: () => ({ effect: "write" as const }) };

export const Player = Schema.Struct({
  album: Schema.NullOr(Schema.String),
  app: Schema.NullOr(Schema.String),
  area: Schema.NullOr(Schema.String),
  artist: Schema.NullOr(Schema.String),
  canAnnounce: Schema.Boolean.annotate({
    description:
      "Whether it can play a clip over what is playing and go back to it.",
  }),
  canSearch: Schema.Boolean,
  contentId: Schema.NullOr(Schema.String),
  entity: HomeId,
  group: Schema.Array(HomeId).annotate({
    description: "The players grouped with it, itself first when it leads.",
  }),
  muted: Schema.NullOr(Schema.Boolean),
  name: Schema.String,
  platform: Schema.NullOr(Schema.String).annotate({
    description: "What drives it: sonos, music_assistant, cast, …",
  }),
  position: Schema.NullOr(Schema.Finite).annotate({
    description: "Seconds in.",
  }),
  duration: Schema.NullOr(Schema.Finite).annotate({
    description: "Seconds long.",
  }),
  source: Schema.NullOr(Schema.String),
  state: Schema.String.annotate({
    description: "playing, paused, idle, off, buffering, unavailable.",
  }),
  title: Schema.NullOr(Schema.String),
  volume: Schema.NullOr(Schema.Finite).annotate({ description: "0 to 1." }),
});
export type Player = typeof Player.Type;

export const players = defineFunction({
  description:
    "Lists every media player (speakers, TVs, music servers' players) with what it is playing, its volume and its group.",
  error: Failure,
  id: "smart-home::media::players",
  title: "List media players",
  input: Schema.Struct({
    area: optional(HomeId, "Only this area."),
    ...paging,
  }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    problems,
    players: Schema.Array(Player),
  }),
  readOnly: true,
});

const Players = Schema.Array(HomeId)
  .check(Schema.isMinLength(1))
  .annotate({ description: "Where: media_player entities." });

// What play and play-from-storage both take beside what to play.
const Enqueue = optional(
  Schema.Literals(["play", "next", "add", "replace"]),
  "What to do with the queue; replace unless given."
);
const Volume = optional(
  Schema.Finite.check(Schema.isBetween({ maximum: 1, minimum: 0 })),
  "Set this volume first, 0 to 1."
);

export const play = defineFunction({
  description:
    'Plays something on players: a name to look up ("Daft Punk", through Music Assistant where it drives the player), a URI (spotify:…, a library id), or an http(s) address of a file or stream. announce plays a clip over what is playing and goes back to it. Playback and volume changes need approval by default.',
  error: Schema.Union([
    Unavailable,
    NotFound,
    Refused,
    BackendFailed,
    Sensitive,
  ]),
  guard: write,
  id: "smart-home::media::play",
  title: "Play media",
  input: takesOnly(
    Schema.Struct({
      announce: optional(
        Schema.Boolean,
        "Play it as an announcement over what is playing, then resume."
      ),
      enqueue: Enqueue,
      media: Schema.NonEmptyString.annotate({
        description: "What to play: a name, a URI or an address.",
      }),
      players: Players,
      radio: optional(
        Schema.Boolean,
        "Keep playing similar music after it (Music Assistant)."
      ),
      type: optional(
        Schema.String,
        "What kind it is: music, track, album, artist, playlist, radio, podcast, url. Guessed unless given."
      ),
      volume: Volume,
    })
  ),
  // Only what the sensitive setting lets through runs here: the person's own everyday things
  // at home. Anything else fails Sensitive and goes through smart-home::actions::call-sensitive.
  onBehalf: "nobody_else",
  output: Schema.Struct({
    players: Schema.Array(Player).annotate({
      description: "The players afterwards.",
    }),
    via: Schema.Literals(["music_assistant", "media_player"]),
  }),
});

/** The only rule that lets smart-home::media::play-from-storage run. */
export const PLAYS_FROM_OWN_STORAGE = "plays-from-own-storage";

// Storage takes object names. Reject absolute URLs and network paths even as keys.
const ObjectName = Schema.NonEmptyString.check(
  Schema.isPattern(/^(?!\s*(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/))/u)
);

export const playFromStorage = defineFunction({
  description:
    "Plays a file from the person's own iii storage (a bucket and a key, never an address) only on exempt players when the rule plays-from-own-storage lists those players and that bucket. home asks storage for a signed link itself and plays it. A guard refusal stops the call. Without this rule's continue the handler refuses with NotAllowed.",
  error: Schema.Union([
    NotAllowed,
    Unavailable,
    NotFound,
    Refused,
    BackendFailed,
    Sensitive,
  ]),
  guard: {
    ...write,
    refusalHint: `Only ${PLAYS_FROM_OWN_STORAGE} can allow this call. Check players and buckets in rules.${PLAYS_FROM_OWN_STORAGE}.`,
  },
  id: "smart-home::media::play-from-storage",
  title: "Play a file from storage",
  input: takesOnly(
    Schema.Struct({
      announce: optional(
        Schema.Boolean,
        "Play it as an announcement over what is playing, then resume. Judged as smart-home::media::play judges one: it needs a person."
      ),
      bucket: ObjectName.annotate({
        description: "The storage bucket the file is in.",
      }),
      enqueue: Enqueue,
      key: ObjectName.annotate({
        description: "The file's key in that bucket. Never an address.",
      }),
      players: Players,
      type: optional(
        Schema.String,
        "What kind it is: music, track, podcast, episode, audiobook, …; music unless given."
      ),
      volume: Volume,
    })
  ),
  // It runs only where a rule of the person's settings lets it through
  // (plays-from-own-storage), on their own players, from their own storage.
  onBehalf: "nobody_else",
  output: Schema.Struct({
    linkMinutes: Schema.Int.annotate({
      description: "How long the signed link the players were given works.",
    }),
    players: Players.annotate({
      description: "The player ids the backend accepted for playback.",
    }),
  }),
});

export const control = defineFunction({
  description:
    "Controls players: play, pause, stop, next, previous, volume, mute, seek, shuffle, repeat, group with others or leave a group. Changes need approval by default.",
  error: Schema.Union([
    Unavailable,
    NotFound,
    Refused,
    BackendFailed,
    Sensitive,
  ]),
  guard: write,
  id: "smart-home::media::control",
  title: "Control media players",
  input: takesOnly(
    Schema.Struct({
      command: Schema.Literals([
        "play",
        "pause",
        "toggle",
        "stop",
        "next",
        "previous",
        "volume",
        "mute",
        "unmute",
        "seek",
        "shuffle",
        "repeat",
        "join",
        "unjoin",
      ]),
      players: Players,
      value: optional(
        Schema.Union([
          Schema.Finite,
          Schema.Boolean,
          Schema.String,
          Schema.Array(HomeId),
        ]),
        "volume: 0 to 1. seek: seconds. shuffle: true or false. repeat: off, one or all. join: the players to add to the first one's group."
      ),
    })
  ),
  // Only what the sensitive setting lets through runs here: the person's own everyday things
  // at home. Anything else fails Sensitive and goes through smart-home::actions::call-sensitive.
  onBehalf: "nobody_else",
  output: Schema.Struct({ players: Schema.Array(Player) }),
});

export const search = defineFunction({
  description:
    "Searches music and media the home's players can play, through the player's backend (a music server's providers when it has one, else the player's own search), a page at a time.",
  error: Failure,
  id: "smart-home::media::search",
  title: "Search for media",
  input: Schema.Struct({
    ...paging,
    player: optional(
      HomeId,
      "Search what this player can play; any that can search unless given."
    ),
    query: Schema.NonEmptyString,
    type: optional(
      Schema.Literals([
        "track",
        "album",
        "artist",
        "playlist",
        "radio",
        "podcast",
        "audiobook",
      ]),
      "Only this kind."
    ),
  }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    results: Schema.Array(Found),
  }),
  readOnly: true,
});

export const browse = defineFunction({
  description:
    "Browses what a player can play, a level at a time: favourites, playlists, radio, a library. Without id, the top level.",
  error: Failure,
  id: "smart-home::media::browse",
  title: "Browse media",
  input: Schema.Struct({
    id: optional(Schema.String, "A child's id from an earlier browse."),
    player: HomeId,
    type: optional(Schema.String, "The child's type from an earlier browse."),
    ...paging,
  }),
  output: Schema.Struct({
    children: Schema.Array(Found),
    next_cursor: NextCursor,
    title: Schema.String,
  }),
  readOnly: true,
});
