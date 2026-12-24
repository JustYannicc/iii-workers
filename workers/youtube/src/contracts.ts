/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers beside the watching layer: what YouTube does that the layer has no
// place for. Lists, their items, subscriptions and what is new go through watching::… (the
// providers in watching.ts); these are search, a video's details and rating, making and
// changing playlists, subscribing, and the history. Every function takes `account`, the name of
// a connected Google account; without it the default account is used.
import { Id } from "connect/service";
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { accountRemoved } from "removed-accounts/contract";
import {
  backendContracts,
  Instant,
  Item,
  List,
  NotOffered,
  Subscription,
} from "watching/backend";

import {
  NoChannel,
  NotWhatWasApproved,
  QuotaBudgetSpent,
  QuotaExceeded,
} from "./errors.ts";
import { service } from "./service.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export { NeedsPersonApproval } from "person-approval/contract";
export {
  clearHistory,
  deleteVideo,
  describeComment,
  describeDelete,
  describeMembership,
  describeSuperChat,
  describeUpdate,
  describeUpload,
  dontRecommend,
  homeFeed,
  joinMembership,
  listComments,
  listMemberships,
  listNotifications,
  notInterested,
  pauseHistory,
  postComment,
  savePlaylist,
  setBell,
  superChat,
  updateVideo,
  uploadVideo,
} from "./elsewhere.contracts.ts";
export { Happened, onLive, onUpload } from "./events.contracts.ts";
export {
  NoChannel,
  NotWhatWasApproved,
  QuotaBudgetSpent,
  QuotaExceeded,
} from "./errors.ts";
export {
  Item,
  List,
  NotOffered,
  NotPossible,
  Subscription,
} from "watching/backend";

/**
 * What any YouTube function can fail with: connect's failures (the first two say what a person
 * has to do), YouTube refusing for its quota, and this engine's daily budget spent.
 */
export const Failure = Schema.Union([
  service.Failure,
  QuotaExceeded,
  QuotaBudgetSpent,
]);

/** What a change that needs a YouTube channel can fail with: connect's failures, or NoChannel. */
export const NeedsChannel = Schema.Union([Failure, NoChannel]);
const { account } = service;

/** The functions the watching layer finds by id: youtube::watching::…, internal. */
export const watching = backendContracts("youtube");
// Each by itself too, so the checks and the registry read them as this worker's functions.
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

const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

const VideoId = Id.annotate({
  description: "A video's id, as in youtube.com/watch?v=<id>.",
});
const PlaylistId = Id.annotate({
  description:
    "A playlist's id, as in youtube.com/playlist?list=<id>, or from watching::lists::list.",
});
const ChannelId = Id.annotate({
  description:
    "A channel's id (UC…), as watching::subscriptions::list gives it.",
});

export const Rating = Schema.Literals(["like", "dislike", "none"]);
export type Rating = typeof Rating.Type;

export const Privacy = Schema.Literals(["private", "unlisted", "public"]);

export const search = defineFunction({
  ...reads,
  description:
    "Searches YouTube for videos. Each search is one of the daily_searches setting's (YouTube gives a project 100 a day); past them it fails with QuotaBudgetSpent before anything is sent. Search when the person asks, not in a loop.",
  error: Failure,
  id: "youtube::videos::search",
  input: Schema.Struct({
    account,
    channel_id: optional(ChannelId, "Only this channel's videos."),
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 1 })),
      "Most to return; the search_results setting (10) unless given."
    ),
    order: optional(
      Schema.Literals(["relevance", "date", "viewCount", "rating"]),
      "relevance unless given."
    ),
    published_after: optional(
      Instant,
      "Only videos published after this time."
    ),
    query: Schema.NonEmptyString.annotate({ description: "What to look for." }),
  }),
  output: Schema.Struct({ items: Schema.Array(Item) }),
});

export const getVideos = defineFunction({
  ...reads,
  description:
    "Details of up to 50 videos by id: title, channel, length, whether live, and how the person rated each.",
  error: Failure,
  id: "youtube::videos::get",
  input: Schema.Struct({
    account,
    ids: Schema.Array(VideoId).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(50)
    ),
  }),
  output: Schema.Struct({
    videos: Schema.Array(Schema.Struct({ item: Item, rating: Rating })),
  }),
});

const RATE_VIDEO = "youtube::videos::rate";

export const rate = defineFunction({
  ...writes,
  approvalDescribe: describeId({ id: RATE_VIDEO }),
  description:
    "Likes or dislikes a video as the person, or takes the rating back (none). A like puts it on Liked videos. A rating is an opinion in the person's name that others are shown, so it runs only on the person's approval of exactly this call, which names the video by its title; after the approval, a video whose title is not that one is not rated (NotWhatWasApproved).",
  error: Schema.Union([Failure, NeedsPersonApproval, NotWhatWasApproved]),
  id: RATE_VIDEO,
  input: Schema.Struct({
    account,
    id: VideoId,
    rating: Rating,
    title: Schema.NonEmptyString.annotate({
      description:
        "The video's title, as YouTube gives it: the person approving reads it, and the video must still carry it.",
    }),
  }),
  onBehalf: "sends",
  output: Schema.Struct({}),
});

/** What the person approving a rating reads; approval-gate calls it. It changes nothing. */
export const describeRate = describeContract(rate);

export const createPlaylist = defineFunction({
  ...writes,
  description:
    "Makes a playlist on the person's channel. Private unless privacy says otherwise.",
  error: NeedsChannel,
  id: "youtube::playlists::create",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account,
    description: optional(Schema.String, "What it is for."),
    privacy: optional(Privacy, "private unless given."),
    title: Schema.NonEmptyString,
  }),
  output: List,
});

export const updatePlaylist = defineFunction({
  ...writes,
  description:
    "Renames one of the person's playlists, or changes its description or privacy.",
  error: NeedsChannel,
  id: "youtube::playlists::update",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account,
    description: optional(Schema.String, "Its new description."),
    id: PlaylistId,
    privacy: optional(Privacy, "Its new privacy."),
    title: optional(Schema.NonEmptyString, "Its new name."),
  }),
  output: List,
});

export const deletePlaylist = defineFunction({
  ...writes,
  description:
    "Deletes one of the person's playlists. The videos on it are not touched.",
  error: NeedsChannel,
  id: "youtube::playlists::delete",
  onBehalf: "nobody_else",
  input: Schema.Struct({ account, id: PlaylistId }),
  output: Schema.Struct({}),
});

const SUBSCRIBE = "youtube::subscriptions::create";

export const subscribe = defineFunction({
  ...writes,
  approvalDescribe: describeId({ id: SUBSCRIBE }),
  description:
    "Subscribes the person to a channel. Its owner sees a new subscriber, so it runs only on the person's approval of exactly this call, which names the channel; after the approval, a channel called otherwise is not subscribed to (NotWhatWasApproved).",
  error: Schema.Union([NeedsChannel, NeedsPersonApproval, NotWhatWasApproved]),
  id: SUBSCRIBE,
  input: Schema.Struct({
    account,
    channel_id: ChannelId,
    name: Schema.NonEmptyString.annotate({
      description:
        "The channel's name, as YouTube gives it: the person approving reads it, and the channel must still carry it.",
    }),
  }),
  onBehalf: "sends",
  output: Subscription,
});

/** What the person approving a subscription reads; approval-gate calls it. It changes nothing. */
export const describeSubscribe = describeContract(subscribe);

export const unsubscribe = defineFunction({
  ...writes,
  description:
    "Unsubscribes the person from a channel. Fails with ServiceRefused (404) when they are not subscribed.",
  error: NeedsChannel,
  id: "youtube::subscriptions::delete",
  onBehalf: "nobody_else",
  input: Schema.Struct({ account, channel_id: ChannelId }),
  output: Schema.Struct({}),
});

export const removeFromHistory = defineFunction({
  ...writes,
  description:
    "Removes a video from the person's YouTube watch history. YouTube's API has no history, so it fails with NotOffered, naming the route that reaches it.",
  error: Schema.Union([Failure, NotOffered]),
  id: "youtube::history::remove",
  onBehalf: "nobody_else",
  refuses: "YouTube's Data API cannot read or change the watch history.",
  input: Schema.Struct({ account, id: VideoId }),
  output: Schema.Struct({}),
});

export const movePlaylistItem = defineFunction({
  ...writes,
  description:
    "Moves a video to a position in one of the person's playlists, 0 the first. A video on it more than once: its first entry moves. Fails with ServiceRefused (404) when the video is not on it.",
  error: NeedsChannel,
  id: "youtube::playlist-items::move",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account,
    item_id: VideoId,
    list: PlaylistId,
    position: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "Where the video goes, 0 the first.",
    }),
  }),
  output: Schema.Struct({}),
});

export const ReportReason = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  secondary: Schema.Array(
    Schema.Struct({ id: Schema.String, label: Schema.String })
  ),
});

export const reportReasons = defineFunction({
  ...reads,
  description:
    "The reasons YouTube takes for reporting a video, with their finer reasons, for youtube::videos::report.",
  error: Failure,
  id: "youtube::videos::report-reasons",
  input: Schema.Struct({
    account,
    language: optional(
      Schema.NonEmptyString,
      "The labels' language, such as en; YouTube's default unless given."
    ),
  }),
  output: Schema.Struct({ reasons: Schema.Array(ReportReason) }),
});

const REPORT_VIDEO = "youtube::videos::report";

export const reportVideo = defineFunction({
  ...writes,
  approvalDescribe: describeId({ id: REPORT_VIDEO }),
  description:
    "Reports a video to YouTube as abusive, in the person's name, for one of youtube::videos::report-reasons. It sends something about someone else in the person's name, so it is marked to run only on the person's approval of exactly this report; this worker sends no reports, so it refuses with NotOffered first, before any approval is asked for or used, and sends nothing.",
  error: Schema.Union([NotOffered, NeedsPersonApproval]),
  id: REPORT_VIDEO,
  refuses:
    "This worker sends no reports: a report is a judgement about someone else's video, which the person makes from the video's Report menu in YouTube's own app.",
  input: Schema.Struct({
    account,
    comments: optional(Schema.String, "What else YouTube should know."),
    id: VideoId,
    language: optional(
      Schema.NonEmptyString,
      "The language the video is in, such as en."
    ),
    reason_id: Schema.NonEmptyString.annotate({
      description: "A reason's id, from youtube::videos::report-reasons.",
    }),
    secondary_reason_id: optional(
      Schema.NonEmptyString,
      "A finer reason's id under it."
    ),
  }),
  onBehalf: "sends",
  output: Schema.Struct({}),
});

/** What the person approving a report reads; approval-gate calls it. It changes nothing. */
export const describeReport = describeContract(reportVideo);

/** Deletes what the worker keeps about removed accounts. */
export const onAccountRemoved = accountRemoved("youtube");
