/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The worker's own functions, its page's among them. The page imports them from here, so it carries
// nothing of the `watching` layer's (backend.contracts.ts).
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import {
  AlreadyFollowed,
  DirectoryUnavailable,
  FeedRefused,
  NoSuchEpisode,
  NoSuchFeed,
  PrivateAddress,
  StoreUnavailable,
} from "./errors.ts";
import {
  Episode,
  EpisodeCard,
  EpisodeId,
  Feed,
  FeedId,
  Instant,
  optional,
  Time,
} from "./shapes.ts";

export {
  AlreadyFollowed,
  DirectoryUnavailable,
  FeedRefused,
  NoSuchEpisode,
  NoSuchFeed,
  PrivateAddress,
  StoreUnavailable,
} from "./errors.ts";
export { Episode, EpisodeCard, Feed } from "./shapes.ts";

const Kept = Schema.Union([NoSuchFeed, StoreUnavailable]);
const Reading = Schema.Union([
  FeedRefused,
  AlreadyFollowed,
  NoSuchFeed,
  StoreUnavailable,
]);

export const search = defineFunction({
  description:
    "Finds podcasts by name or maker in Apple's public directory. The words go to Apple. Follow one with podcasts::feeds::follow { address }.",
  error: DirectoryUnavailable,
  id: "podcasts::search",
  input: Schema.Struct({
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 1 })),
      "Most to return, 10 unless given."
    ),
    query: Schema.NonEmptyString.check(Schema.isMaxLength(200)),
  }),
  output: Schema.Struct({
    podcasts: Schema.Array(
      Schema.Struct({
        address: Schema.String.annotate({
          description: "Where its feed is; pass it on to follow it.",
        }),
        author: Schema.optionalKey(Schema.String),
        episodes: Schema.optionalKey(Schema.Int),
        image: Schema.optionalKey(Schema.String),
        title: Schema.String,
      })
    ),
  }),
  readOnly: true,
});

export const follow = defineFunction({
  description:
    "Follows a podcast feed: reads it now, keeps its episodes, and reads it again on a schedule. Its old episodes are not reported as new. An address that plainly holds the person's own key (a paid show's) is refused with PrivateAddress: ask the person to add it on the Podcasts page, never to paste it into a chat.",
  error: Schema.Union([
    AlreadyFollowed,
    FeedRefused,
    PrivateAddress,
    StoreUnavailable,
  ]),
  id: "podcasts::feeds::follow",
  input: Schema.Struct({
    address: optional(Schema.NonEmptyString, "The feed's public address."),
    public: optional(
      Schema.Boolean,
      "True when anybody can have the address, as when it came from podcasts::search. Without it, one that might hold a key is kept secret, and its shows' titles stay out of events."
    ),
    secret: optional(
      Schema.String.check(
        Schema.isPattern(/^(?:secret:\/\/)?[A-Za-z0-9._-]{1,200}$/u)
      ),
      "Instead of address: the name of a secret that holds a private feed's address, kept in iii's secrets with podcasts among its consumers."
    ),
  }).check(
    Schema.makeFilter(
      ({ address, secret }) =>
        (address === undefined) !== (secret === undefined) ||
        "give either address or secret"
    )
  ),
  onBehalf: "nobody_else",
  output: Feed,
});

const open = optional(
  Schema.Boolean,
  "True when anybody can have this address. It is kept secret, and the links in the feed with it, unless this is true."
);

// The page's own way in, where the person types the address: a call from anywhere else would have
// put a private one into a chat or another worker's traces first.
export const add = defineFunction({
  callers: "app",
  description:
    "Follows a feed whose address the person typed on the Podcasts page, private ones included, with its user name and password when it asks for them.",
  error: Schema.Union([AlreadyFollowed, FeedRefused, StoreUnavailable]),
  id: "podcasts::feeds::add",
  // Its input holds an address that may be the person's key: nobody observes it.
  observable: false,
  input: Schema.Struct({
    address: Schema.NonEmptyString,
    password: Schema.optionalKey(Schema.String),
    public: open,
    username: Schema.optionalKey(Schema.String),
  }),
  onBehalf: "nobody_else",
  output: Feed,
  visibility: ["app"],
});

export const move = defineFunction({
  callers: "app",
  description:
    "Reads a followed feed from another address from now on, such as a paid show's new private one. Its episodes and where the person is in them stay.",
  error: Reading,
  id: "podcasts::feeds::move",
  // Its input holds an address that may be the person's key: nobody observes it.
  observable: false,
  input: Schema.Struct({
    address: Schema.NonEmptyString,
    id: FeedId,
    password: Schema.optionalKey(Schema.String),
    public: open,
    username: Schema.optionalKey(Schema.String),
  }),
  onBehalf: "nobody_else",
  output: Feed,
  visibility: ["app"],
});

export const importFeeds = defineFunction({
  callers: "app",
  description:
    "Follows every feed of an OPML file, the list podcast apps export. Each is read within minutes; its old episodes are not reported as new.",
  error: Schema.Union([FeedRefused, StoreUnavailable]),
  id: "podcasts::feeds::import",
  // Its input holds an address that may be the person's key: nobody observes it.
  observable: false,
  input: Schema.Struct({
    opml: Schema.NonEmptyString.check(Schema.isMaxLength(5_000_000)),
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    added: Schema.Int,
    already: Schema.Int.annotate({ description: "Followed before." }),
    unusable: Schema.Int.annotate({
      description: "Entries without an address a feed can be read from.",
    }),
  }),
  visibility: ["app"],
});

export const listFeeds = defineFunction({
  description:
    "The podcast feeds followed, the one with the newest episode first, with why one could not be read lately.",
  error: StoreUnavailable,
  id: "podcasts::feeds::list",
  input: Schema.Struct({
    unfollowed: optional(
      Schema.Boolean,
      "True for those no longer followed too."
    ),
  }),
  output: Schema.Struct({ feeds: Schema.Array(Feed) }),
  readOnly: true,
});

export const getFeed = defineFunction({
  description: "One podcast feed.",
  error: Kept,
  id: "podcasts::feeds::get",
  input: Schema.Struct({ id: FeedId }),
  output: Feed,
  readOnly: true,
});

export const refresh = defineFunction({
  description:
    "Reads one followed feed now instead of at its next turn. A feed read less than a minute ago is not asked again.",
  error: Schema.Union([FeedRefused, NoSuchFeed, StoreUnavailable]),
  id: "podcasts::feeds::refresh",
  input: Schema.Struct({ id: FeedId }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    changed: Schema.Int.annotate({
      description: "Known episodes whose details changed.",
    }),
    feed: Feed,
    new: Schema.Int.annotate({ description: "Episodes not seen before." }),
  }),
});

export const unfollow = defineFunction({
  description:
    "Stops reading a feed. Its episodes and address are kept, so podcasts::feeds::resume takes it up again.",
  error: Kept,
  id: "podcasts::feeds::unfollow",
  input: Schema.Struct({ id: FeedId }),
  onBehalf: "nobody_else",
  output: Feed,
});

export const resume = defineFunction({
  description:
    "Follows a feed again that was unfollowed. What came out meanwhile is kept and not reported as new.",
  error: Kept,
  id: "podcasts::feeds::resume",
  input: Schema.Struct({ id: FeedId }),
  onBehalf: "nobody_else",
  output: Feed,
});

const REMOVE = { id: "podcasts::feeds::remove" };

export const remove = defineFunction({
  ...REMOVE,
  approvalDescribe: describeId(REMOVE),
  description:
    "Deletes a feed for good: its episodes, where the person is in them, and the private address kept for it. podcasts::feeds::unfollow only stops it. Ask the person first.",
  error: Schema.Union([FeedRefused, NoSuchFeed, StoreUnavailable]),
  input: Schema.Struct({
    id: FeedId,
    title: Schema.String.annotate({
      description: "The show's title, which the person reads when asked.",
    }),
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({ id: FeedId }),
});

/** What the person reads where the deployment asks before a removal; it changes nothing. */
export const describeRemove = describeContract(remove);

export const listEpisodes = defineFunction({
  description:
    "Podcast episodes, newest first: of one feed or of all, since a time, or with words in their title, show or description.",
  error: StoreUnavailable,
  id: "podcasts::episodes::list",
  input: Schema.Struct({
    cursor: optional(Schema.String, "next_cursor from the previous page."),
    feed_id: optional(FeedId, "Only this feed's."),
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 200, minimum: 1 })),
      "Most to return, 50 unless given."
    ),
    search: optional(
      Schema.NonEmptyString.check(Schema.isMaxLength(200)),
      "Words to look for, as they are written."
    ),
    since: optional(
      Instant,
      "Only episodes that came out at or after this time."
    ),
  }),
  output: Schema.Struct({
    episodes: Schema.Array(EpisodeCard),
    next_cursor: Schema.NullOr(Schema.String),
  }),
  readOnly: true,
});

export const getEpisode = defineFunction({
  description:
    "One podcast episode: what it is about, its recording and other forms of it, its chapters file and transcripts.",
  error: Schema.Union([NoSuchEpisode, StoreUnavailable]),
  id: "podcasts::episodes::get",
  input: Schema.Struct({ id: EpisodeId }),
  output: Episode,
  readOnly: true,
});

export const NewEpisode = Schema.Struct({
  episode_id: EpisodeId,
  event_id: Schema.String.annotate({
    description: "The same each time this episode is reported.",
  }),
  feed_id: FeedId,
  published_at: Schema.optionalKey(Time),
  show: optional(Schema.String, "The show's title, for a public feed."),
  title: optional(Schema.String, "The episode's title, for a public feed."),
});
export type NewEpisode = typeof NewEpisode.Type;

export const onEpisode = defineFunction({
  description:
    "Raised once for each new episode of a followed podcast feed, at least once while observed; dedupe on event_id. A private feed's episode carries only ids. Observe it; never call it. Read it with podcasts::episodes::get { id: episode_id }.",
  id: "podcasts::on-episode",
  input: NewEpisode,
  output: NewEpisode,
  private: true,
});

const FeedsChange = Schema.Struct({
  change: Schema.Literals(["added", "moved", "imported"]),
});
export type FeedsChange = typeof FeedsChange.Type;

export const onFeedsChange = defineFunction({
  description:
    "Raised when feeds were added, moved or imported on the Podcasts page, whose functions nobody can observe since they take private addresses. It says only which. Observe it to read podcasts::feeds::list again; never call it.",
  id: "podcasts::on-feeds-change",
  input: FeedsChange,
  output: FeedsChange,
  private: true,
});
