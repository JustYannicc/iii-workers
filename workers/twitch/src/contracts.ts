/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers. Two halves:
//  - its place behind the watching layer: the ten `twitch::watching::…` functions, internal,
//    that watching:: calls (providerContracts from watching/contracts);
//  - what only Twitch has, under its own name: who is live now, a channel's videos, search and a
//    paid subscription; chat and clips (contracts-social.ts); blocks, chat colour and emotes
//    (contracts-account.ts); a channel's schedule and the top categories; and what Twitch's app
//    does that needs another route (contracts-refusals.ts, contracts-purchases.ts,
//    contracts-site.ts), each refusing with the route that does it; and two events, a followed
//    channel going live and its past broadcast becoming available (contracts-events.ts).
// Every function that asks Twitch takes `account`, the name of a connected Twitch account; the
// default without it.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { accountRemoved } from "removed-accounts/contract";
import { backendContracts, ServiceFailed } from "watching/backend";

import { service } from "./service.ts";
import {
  cursor,
  first,
  NextCursor,
  optional,
  SearchedChannel,
  Stream,
  TwitchId,
  Video,
  VideoType,
} from "./shapes.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export { NotOffered, NotPossible, ServiceFailed } from "watching/backend";
export { SignInRequired } from "connect/contracts";
export { Stream, Video } from "./shapes.ts";
export { Happened, onLive, onPastBroadcast } from "./contracts-events.ts";
export {
  Clip,
  createClip,
  describeCreateClip,
  describeSendChat,
  listClips,
  SendFailure,
  sendChat,
  WrongChannel,
} from "./contracts-social.ts";
export { NeedsPersonApproval } from "person-approval/contract";
export {
  ChatColor,
  Emote,
  describeSetChatColor,
  describeSetProfile,
  getChatColor,
  setProfile,
  listBlocks,
  listEmotes,
  setBlocked,
  setChatColor,
} from "./contracts-account.ts";
export {
  ApprovedRefusal,
  buySubscription,
  cheer,
  describeBuySubscription,
  describeCheer,
  describePredict,
  describeRedeemReward,
  describeSetFollowing,
  describeSendWhisper,
  describeVotePoll,
  getChannelPoints,
  getPrediction,
  listWhispers,
  predict,
  readChat,
  redeemReward,
  Refusal,
  sendWhisper,
  setFollowing,
  votePoll,
} from "./contracts-refusals.ts";
export {
  buyBits,
  buyTurbo,
  claimDrop,
  claimPrimeLoot,
  describeBuyBits,
  describeBuyTurbo,
  describeDonateToCharity,
  describePrimeSubscribe,
  donateToCharity,
  getBits,
  listDrops,
  listPrimeLoot,
  primeSubscribe,
} from "./contracts-purchases.ts";
export {
  changeAccountSettings,
  describeChangeAccountSettings,
  describeModerate,
  describeSendReport,
  describeUpdateChannel,
  describeUseExtension,
  followCategory,
  getHypeTrain,
  moderate,
  playVideo,
  sendReport,
  setNotifications,
  updateChannel,
  useExtension,
} from "./contracts-site.ts";

/** What any Twitch function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
const { account } = service;

// The contracts Twitch serves behind the watching layer (src/watching.ts implements them), each
// exported by name so the registry and check:worker see them as Twitch's own.
export const watching = backendContracts("twitch");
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

export const followedStreams = defineFunction({
  title: "List followed channels that are live",
  description:
    "The channels the person follows that are live on Twitch now, most viewers first, with title, category and viewers.",
  error: Schema.Union([Failure, ServiceFailed]),
  id: "twitch::streams::followed",
  input: Schema.Struct({ account, cursor, limit: first(2000, 100) }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    streams: Schema.Array(Stream),
  }),
  readOnly: true,
});

export const listVideos = defineFunction({
  title: "List a channel's videos",
  description:
    "One Twitch channel's videos, newest first: past broadcasts (archive), highlights and uploads.",
  error: Failure,
  id: "twitch::videos::list",
  input: Schema.Struct({
    account,
    channel_id: TwitchId,
    cursor,
    limit: first(100, 20),
    type: optional(VideoType, "Only this kind; every kind unless given."),
  }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    videos: Schema.Array(Video),
  }),
  readOnly: true,
});

export const searchChannels = defineFunction({
  title: "Search channels",
  description:
    "Finds Twitch channels by name, or live channels by name or category, whether the person follows them or not.",
  error: Failure,
  id: "twitch::channels::search",
  input: Schema.Struct({
    account,
    cursor,
    limit: first(100, 20),
    live_only: optional(
      Schema.Boolean,
      "Only channels live now, matched on category too; false unless given."
    ),
    query: Schema.NonEmptyString.annotate({
      description:
        "The start of a channel's name; with live_only, the start of any word in its name or the category it streams.",
    }),
  }),
  output: Schema.Struct({
    channels: Schema.Array(SearchedChannel),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

export const checkSubscription = defineFunction({
  title: "Check whether you subscribe to a channel",
  description:
    "Whether the person pays for one Twitch channel (a sub), with its tier and whether it was a gift. Followed or not; one channel a call.",
  error: Failure,
  id: "twitch::subscriptions::check",
  input: Schema.Struct({
    account,
    channel_id: TwitchId.annotate({
      description:
        "The one channel asked about; each call checks one, as Twitch's request does.",
    }),
  }),
  output: Schema.Struct({
    gift: optional(Schema.Boolean, "Whether someone gifted it."),
    reason: optional(
      Schema.String,
      "Why Twitch would not say, when subscribed is unknown: a sub product it keeps out of its API."
    ),
    subscribed: Schema.Union([
      Schema.Boolean,
      Schema.Literal("unknown"),
    ]).annotate({
      description:
        "true or false; unknown for a subscription product Twitch keeps out of its API.",
    }),
    tier: optional(Schema.String, "Tier 1, Tier 2 or Tier 3."),
  }),
  readOnly: true,
});

export const ScheduledStream = Schema.Struct({
  canceled: Schema.Boolean.annotate({
    description: "true when the channel called this one off.",
  }),
  category: Schema.NullOr(Schema.String),
  ends_at: Schema.NullOr(Schema.String),
  id: Schema.String,
  recurring: Schema.Boolean,
  starts_at: Schema.String,
  title: Schema.String,
});

export const getSchedule = defineFunction({
  title: "Show a channel's schedule",
  description:
    "A Twitch channel's streaming schedule: the streams it plans, soonest first, and a break it announced. Empty for a channel that keeps none.",
  error: Failure,
  id: "twitch::schedule::get",
  input: Schema.Struct({
    account,
    channel_id: TwitchId,
    cursor,
    limit: first(25, 20),
  }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    streams: Schema.Array(ScheduledStream),
    vacation: Schema.NullOr(
      Schema.Struct({ ends_at: Schema.String, starts_at: Schema.String })
    ).annotate({ description: "A break the channel announced, if any." }),
  }),
  readOnly: true,
});

export const topCategories = defineFunction({
  title: "List the top categories",
  description:
    "The categories most watched on Twitch now, such as games, most viewers first.",
  error: Failure,
  id: "twitch::categories::top",
  input: Schema.Struct({ account, cursor, limit: first(100, 20) }),
  output: Schema.Struct({
    categories: Schema.Array(
      Schema.Struct({
        box_art: Schema.String.annotate({
          description: "A picture of it, as an address.",
        }),
        id: Schema.String,
        name: Schema.String,
      })
    ),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

/** Deletes what the worker keeps about removed accounts. */
export const onAccountRemoved = accountRemoved("twitch");
