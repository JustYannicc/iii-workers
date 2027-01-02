// Playing things on the person's players through their server, recordings, and what Plex's apps
// do that this worker does not: each of those still has a function, which refuses with NotOffered
// naming why and the route it needs.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { takesOnly } from "person-approval/line";
import { NotOffered } from "watching/backend";

import { plexTv } from "./service.ts";

const { account, Failure } = plexTv;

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
  title: "List players",
  description:
    "The Plex players the person's server can reach and control now: TVs, phones, Plex apps.",
  error: Failure,
  id: "plex::players::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ players: Schema.Array(Player) }),
  readOnly: true,
});

export const controlPlayback = defineFunction({
  title: "Pause, resume or skip",
  description:
    "Pauses, resumes, stops or skips what a player plays, through the person's server.",
  error: Failure,
  id: "plex::playback::control",
  input: takesOnly(
    Schema.Struct({
      account,
      action: Schema.Literals([
        "play",
        "pause",
        "stop",
        "skip-next",
        "skip-previous",
      ]),
      player: PlayerId,
    })
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({}),
});

export const seekPlayback = defineFunction({
  title: "Jump to a position",
  description:
    "Moves what a player plays to a position, through the person's server.",
  error: Failure,
  id: "plex::playback::seek",
  input: takesOnly(
    Schema.Struct({
      account,
      player: PlayerId,
      position_seconds: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    })
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({}),
});

export const castItem = defineFunction({
  title: "Play on a device (not offered)",
  description:
    "Starts an item from the person's server on one of their players. Refuses with NotOffered.",
  error: Schema.Union([NotOffered, Failure]),
  id: "plex::playback::cast",
  input: takesOnly(
    Schema.Struct({
      account,
      item_id: PlexId,
      player: PlayerId,
      position_seconds: Schema.optionalKey(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
      ),
    })
  ),
  onBehalf: "nobody_else",
  refuses:
    "A player fetches what it plays with a token the command hands it, and this worker never holds the token",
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
  title: "List planned recordings",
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
  title: "Download a file (not offered)",
  description:
    "Downloads an item's file from the person's server, as Plex's apps do for offline viewing. Refuses with NotOffered.",
  error: Refusal,
  id: "plex::items::download",
  input: takesOnly(Schema.Struct({ account, id: PlexId })),
  onBehalf: "nobody_else",
  refuses: "A film is gigabytes, more than connect hands on in one answer",
  output: Schema.Struct({
    bucket: Schema.String,
    key: Schema.String,
  }),
});

export const liveTvGuide = defineFunction({
  title: "Show what's on TV (not offered)",
  description:
    "What is on live TV now and next, from a tuner on the person's server. Refuses with NotOffered.",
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
  title: "Plan a recording (not offered)",
  description:
    "Sets the server to record a show or an airing from live TV. Refuses with NotOffered.",
  error: Refusal,
  id: "plex::recordings::schedule",
  input: takesOnly(
    Schema.Struct({
      account,
      airing: Schema.NonEmptyString.annotate({
        description: "The airing's id from plex::live-tv::guide.",
      }),
      whole_show: Schema.Boolean,
    })
  ),
  onBehalf: "nobody_else",
  refuses:
    "The server's DVR schedule takes a recording template, which this worker does not write",
  output: Schema.Struct({ id: Schema.String }),
});

const SHARE = "plex::libraries::share";

/**
 * Sharing gives another person access in the person's name (`onBehalf: "sends"`), so once its
 * route is built it runs only after the person approves exactly this call: keep it in the
 * deployment's `always_ask`. Nothing serves its route, so it refuses with NotOffered before
 * anything is asked of the person.
 */
export const shareLibrary = defineFunction({
  title: "Share a library (not offered)",
  approvalDescribe: describeId({ id: SHARE }),
  description:
    "Shares libraries of the person's server with another Plex user, as Plex's apps do. It gives another person access in the person's name, and nothing serves its route: it refuses with NotOffered before anything is asked of the person.",
  error: Schema.Union([NotOffered, Failure, NeedsPersonApproval]),
  id: SHARE,
  input: takesOnly(
    Schema.Struct({
      account,
      libraries: Schema.Array(
        Schema.NonEmptyString.annotate({
          description: "A library's title, as plex::libraries::list shows it.",
        })
      ).check(Schema.isMinLength(1)),
      with: Schema.NonEmptyString.annotate({
        description: "The Plex user's name or email to share with.",
      }),
    })
  ),
  onBehalf: "sends",
  output: Schema.Struct({}),
  refuses:
    "Sharing is done at plex.tv, whose sharing API is not on an origin this worker's plex-tv account reaches",
});

/** What the person approving a share would read; approval-gate calls it. It changes nothing. */
export const describeShare = describeContract(shareLibrary);
