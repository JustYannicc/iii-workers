/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What only Plex has, beside what it serves to the watching layer (watching.ts): what plays on
// the server now, its libraries, items, search, following plays into the watch history, and the
// plays as an event. Every function takes `account`, the name of a connected Plex account; without
// it the default account is used.
import { Schema } from "effect";
import { HttpReply, HttpRequest } from "iii-effect-adapters/http-api";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";
import { backendContracts, Item, providerContracts } from "watching/backend";

import { ContainerCursor } from "./library.contracts.ts";
import { plexTv } from "./service.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export { NeedsPersonApproval } from "person-approval/contract";
export {
  Collection,
  addToCollection,
  createPlaylist,
  deletePlaylist,
  describeDeletePlaylist,
  describeRating,
  listCollectionItems,
  listCollections,
  naming,
  NotThatItem,
  NotThatPlaylist,
  rateItem,
  removeFromCollection,
  renamePlaylist,
} from "./library.contracts.ts";
export {
  Player,
  Recording,
  castItem,
  controlPlayback,
  describeShare,
  download,
  listPlayers,
  listRecordings,
  liveTvGuide,
  scheduleRecording,
  seekPlayback,
  shareLibrary,
} from "./playback.contracts.ts";

/** What any Plex function can fail with. The first two say what a person has to do. */
export const { Failure } = plexTv;
const { account } = plexTv;

const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

const PlexId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9]{1,64}$/u)
).annotate({
  description: "A Plex item's id (its ratingKey).",
});

export const PlexServer = Schema.Struct({
  chosen: Schema.Boolean.annotate({
    description:
      "Whether the worker uses this one: the server setting names it, or it is the only one or the one owned.",
  }),
  id: Schema.String.annotate({
    description: "Plex's id for the server, which the server setting may name.",
  }),
  name: Schema.String,
  owned: Schema.Boolean.annotate({
    description:
      "Whether the account owns it. A server shared with the account refuses what only its owner may do, and gives no plays as they happen.",
  }),
});

export const listServers = defineFunction({
  title: "List servers",
  description:
    "The Plex servers the account reaches, its own and those shared with it, as plex.tv lists them, and which one the worker uses. No server's token is in the answer: connect keeps them.",
  error: Failure,
  id: "plex::servers::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    servers: Schema.Array(PlexServer),
    watch_history: Schema.Struct({
      from: Schema.Literals(["server", "account"]).annotate({
        description:
          "Where the person's plays are followed from: the server's own plays and history when the account owns the server used, else the account's watch history at plex.tv.",
      }),
      note: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "What the person has to do for plays to be followed, in one sentence, when something is missing.",
        })
      ),
      synced: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "For the account's watch history: whether Plex keeps it (Sync My Watch State and Ratings). Left out when plex.tv did not say.",
        })
      ),
    }),
  }),
  readOnly: true,
});

/** One play on the server right now. */
export const Session = Schema.Struct({
  device: Schema.String.annotate({
    description: "The player's name, such as Living Room TV.",
  }),
  item: Item,
  position_seconds: Schema.Int,
  product: Schema.optionalKey(Schema.String),
  session: Schema.String.annotate({
    description:
      "The server's id for this play; key-<n> when the server gives only its reused session number.",
  }),
  state: Schema.String.annotate({
    description: "playing, paused or buffering.",
  }),
  user: Schema.String.annotate({
    description: "The Plex user watching, by name.",
  }),
  user_id: Schema.String,
});
export type Session = typeof Session.Type;

export const listSessions = defineFunction({
  title: "Show what's playing now",
  description:
    "What plays on the person's Plex server right now: who, on which device, how far in, playing or paused.",
  error: Failure,
  id: "plex::sessions::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ sessions: Schema.Array(Session) }),
  readOnly: true,
});

export const Library = Schema.Struct({
  id: Schema.String,
  kind: Schema.String.annotate({
    description: "movie, show, artist or photo.",
  }),
  title: Schema.String,
});

export const listLibraries = defineFunction({
  title: "List libraries",
  description:
    "The libraries on the person's Plex server, such as Movies and TV Shows.",
  error: Failure,
  id: "plex::libraries::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ libraries: Schema.Array(Library) }),
  readOnly: true,
});

const Paged = Schema.Struct({
  items: Schema.Array(Item),
  next_cursor: Schema.NullOr(Schema.String),
});

export const listLibraryItems = defineFunction({
  title: "List what a library holds",
  description:
    "What one library holds, a page at a time, optionally only what the person has not watched.",
  error: Failure,
  id: "plex::library-items::list",
  input: Schema.Struct({
    account,
    cursor: optional(Schema.String, "next_cursor from the previous page."),
    library: Schema.String.check(Schema.isPattern(/^[0-9]{1,10}$/u)).annotate({
      description: "The library's id from plex::libraries::list.",
    }),
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 200, minimum: 1 })),
      "Most to return, 50 unless given."
    ),
    unwatched: optional(
      Schema.Boolean,
      "Only what the person has not watched."
    ),
  }),
  output: Paged,
  readOnly: true,
});

export const getItem = defineFunction({
  title: "Show a film or show",
  description:
    "One item on the server, with its children for a show or season (seasons, episodes) and where the person stands in it.",
  error: Failure,
  id: "plex::items::get",
  input: Schema.Struct({
    account,
    children_cursor: optional(
      ContainerCursor,
      "The next_children_cursor from the previous page of this show's seasons or this season's episodes."
    ),
    id: PlexId,
  }),
  output: Schema.Struct({
    children: Schema.Array(Item),
    finished: Schema.Boolean,
    item: Item,
    next_children_cursor: Schema.NullOr(Schema.String).annotate({
      description:
        "Pass this as children_cursor with the same item for more children, or stop when it is null.",
    }),
    position_seconds: Schema.Int,
    summary: Schema.optionalKey(Schema.String),
    view_count: Schema.Int,
  }),
  readOnly: true,
});

export const searchItems = defineFunction({
  title: "Search the server",
  description:
    "Finds films, shows, seasons and episodes on the person's Plex server by title.",
  error: Failure,
  id: "plex::items::search",
  input: Schema.Struct({
    account,
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 1 })),
      "Most to return, 10 unless given."
    ),
    query: Schema.NonEmptyString,
  }),
  output: Schema.Struct({
    items: Schema.Array(Item),
    more: Schema.Boolean.annotate({
      description:
        "True when the combined matches exceeded the limit, or a group was cut or reached it and Plex may have more.",
    }),
  }),
  readOnly: true,
});

/** A play on the server starting, pausing, resuming, moving, or ending. */
export const PlayEvent = Schema.Struct({
  at: Schema.String,
  device: Schema.String,
  item: Item,
  position_seconds: Schema.Int,
  session: Schema.String,
  state: Schema.Literals(["playing", "paused", "buffering", "stopped"]),
  user: Schema.String,
});
export type PlayEvent = typeof PlayEvent.Type;

export const checkPlays = defineFunction({
  title: "Check what was played",
  description:
    "Looks at the Plex server now: records what plays and what finished in the watch history (watching::history::record) and raises plex::on-play for each change. On a server shared with the account it reads the account's own watch history at plex.tv instead (finished plays only, no plex::on-play), which needs Sync My Watch State and Ratings on in Plex. It runs by itself every poll_seconds while a Plex account is connected.",
  error: Failure,
  id: "plex::plays::check",
  input: takesOnly(Schema.Struct({})),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    finished: Schema.Int.annotate({
      description: "Finished plays read from the server's history.",
    }),
    joined: Schema.Boolean.annotate({
      description:
        "True when a check was already running: this one joined it, and it looks once more when done.",
    }),
    lost: Schema.Int.annotate({
      description:
        "Plays the watch history could not take; they are read again at the next check.",
    }),
    playing: Schema.Int.annotate({
      description: "Plays on the server now that are followed.",
    }),
    recorded: Schema.Int.annotate({
      description: "Changes the watch history took.",
    }),
  }),
});

export const onPlay = defineFunction({
  description:
    "Raised when a followed play on the Plex server starts, pauses, resumes or stops. Only on a server the account owns: a server shared with the account gives no plays as they happen, so there it is never raised. Observe it; never call it.",
  id: "plex::on-play",
  input: PlayEvent,
  output: PlayEvent,
  private: true,
});

export const onAccountChanged = defineFunction({
  description:
    "Starts or stops following when a Plex server account is connected or removed in connect. It observes connect::accounts::on-changed; agents do not call it.",
  id: "plex::on-account-changed",
  // What of connect's AccountEvent it reads; the rest of the event is left out.
  input: Schema.Struct({
    input: Schema.Struct({
      account: Schema.String,
      service: Schema.String,
      status: Schema.String,
    }),
  }),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({
    following: Schema.Boolean.annotate({
      description: "Whether a Plex server account is connected now.",
    }),
  }),
  // Not private: the engine refuses to deliver an observation to a private function. Agents are
  // denied it in iii-permissions.yaml.
});

export const WEBHOOK_PATH = "/plex/webhook";

export const webhook = defineFunction({
  description:
    "Where a Plex server's webhook points (POST /plex/webhook): it makes the worker look at the server at once. What the webhook says is not trusted; the server is asked.",
  guard: {
    unguarded:
      "A webhook from the person's server; it only makes the worker read the server sooner.",
  },
  id: "plex::webhook",
  input: HttpRequest,
  internal: true,
  onBehalf: "nobody_else",
  output: HttpReply,
});

// The contracts Plex serves behind the watching layer (src/watching.ts and src/lists.ts implement
// them), each exported by name so the registry and check:worker see them as Plex's own.
const watching = backendContracts("plex");
export const watchingVersion = watching.version;
export const watchingLists = watching.lists;
export const watchingListItems = watching.listItems;
export const watchingAddToList = watching.addToList;
export const watchingRemoveFromList = watching.removeFromList;
export const watchingSubscriptions = watching.subscriptions;
export const watchingReleases = watching.releases;
export const watchingProgress = watching.progress;
export const watchingSetProgress = watching.setProgress;
export const watchingSetWatched = watching.setWatched;
export const watchingHistory = watching.history;
// One a backend only may serve, so backendContracts leaves it out.
export const watchingFind = providerContracts("plex").find;
