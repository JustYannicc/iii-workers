// What a person does in YouTube's own app that this worker does not reach, each with its function
// so the gap is visible and a caller learns why: memberships, the bell on a subscription, the home
// feed, "not interested", "don't recommend channel", notifications, comments, Super Chat, pausing
// and clearing the history, saving someone else's playlist, and the person's own videos. Each
// refuses with NotOffered, naming the route that reaches it. Commenting sends something to other
// people in the person's name (onBehalf "sends"), and memberships and Super Chat spend their
// money ("spends"): those three are marked for the person's approval of exactly that call
// (person-approval), each with a describe function saying what it would do, from which account,
// for how much, and each refuses first, before any approval is asked for or used.
import { Id } from "connect/service";
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { takesOnly } from "person-approval/line";
import { NotOffered } from "watching/backend";

import { service } from "./service.ts";

const { account } = service;

const VideoId = Id.annotate({
  description: "A video's id, as in youtube.com/watch?v=<id>.",
});
const ChannelId = Id.annotate({
  description:
    "A channel's id (UC…), as watching::subscriptions::list gives it.",
});
const Done = Schema.Struct({});

export const listMemberships = defineFunction({
  title: "List channel memberships (not offered)",
  ...reads,
  description:
    "The channels the person pays a membership to. YouTube's API shows memberships only to the channel's owner, so it refuses with NotOffered, naming the signed-in web sessions route.",
  error: NotOffered,
  id: "youtube::memberships::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    channels: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        tier: Schema.String,
      })
    ),
  }),
});

const Amount = Schema.Finite.check(Schema.isGreaterThan(0));
const Currency = Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/u)).annotate({
  description: "An ISO 4217 code, such as USD.",
});

const JOIN_MEMBERSHIP = "youtube::memberships::join";

export const joinMembership = defineFunction({
  title: "Join a channel (not offered)",
  ...writes,
  approvalDescribe: describeId({ id: JOIN_MEMBERSHIP }),
  description:
    "Joins a channel's paid membership, at a tier. It spends the person's money, so it is marked to run only on the person's approval of exactly this call; YouTube's API cannot join one, so it refuses with NotOffered first, before any approval is asked for or used, and sends nothing.",
  error: Schema.Union([NotOffered, NeedsPersonApproval]),
  id: JOIN_MEMBERSHIP,
  refuses:
    "YouTube's API cannot join a membership; the person confirms the payment in Google's own dialog.",
  input: takesOnly(
    Schema.Struct({
      account,
      amount: Amount.annotate({
        description:
          "What the tier costs a month, in currency, as the channel's join page shows it.",
      }),
      channel_id: ChannelId,
      currency: Currency,
      tier: Schema.NonEmptyString.annotate({
        description: "The tier's name, as the channel's join page shows it.",
      }),
    })
  ),
  onBehalf: "spends",
  output: Done,
});

/** What the person approving a membership reads; approval-gate calls it. It changes nothing. */
export const describeMembership = describeContract(joinMembership);

export const setBell = defineFunction({
  title: "Set a channel's bell (not offered)",
  ...writes,
  description:
    "Sets the bell on a subscription: all, personalized or none. YouTube's API has no bell, so it refuses with NotOffered, naming the signed-in web sessions route.",
  error: NotOffered,
  id: "youtube::subscriptions::bell",
  onBehalf: "nobody_else",
  refuses: "YouTube's API has no notification setting for a subscription.",
  input: takesOnly(
    Schema.Struct({
      account,
      channel_id: ChannelId,
      bell: Schema.Literals(["all", "personalized", "none"]),
    })
  ),
  output: Done,
});

export const homeFeed = defineFunction({
  title: "Show recommended videos (not offered)",
  ...reads,
  description:
    "What YouTube recommends to the person on its home page. YouTube's API has no home feed, so it refuses with NotOffered, naming the signed-in web sessions route.",
  error: NotOffered,
  id: "youtube::feed::home",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    items: Schema.Array(
      Schema.Struct({ id: Schema.String, title: Schema.String })
    ),
  }),
});

export const notInterested = defineFunction({
  title: "Hide a suggestion (not offered)",
  ...writes,
  description:
    "Tells YouTube the person is not interested in a recommended video. YouTube's API has no such feedback, so it refuses with NotOffered, naming the signed-in web sessions route.",
  error: NotOffered,
  id: "youtube::videos::not-interested",
  onBehalf: "nobody_else",
  refuses:
    "YouTube's API has no feedback on recommendations; the home feed's own menu sends it.",
  input: takesOnly(Schema.Struct({ account, id: VideoId })),
  output: Done,
});

export const listNotifications = defineFunction({
  title: "List notifications (not offered)",
  ...reads,
  description:
    "The person's YouTube notifications (the bell in the app's top bar). YouTube's API has none, so it refuses with NotOffered, naming the signed-in web sessions route.",
  error: NotOffered,
  id: "youtube::notifications::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    notifications: Schema.Array(
      Schema.Struct({
        text: Schema.String,
        at: Schema.optionalKey(Schema.String),
      })
    ),
  }),
});

export const listComments = defineFunction({
  title: "Read a video's comments (not offered)",
  ...reads,
  description:
    "The comments on a video. YouTube's API offers them and YouTube (changes) has the permission, but this worker does not read them yet, so it refuses with NotOffered.",
  error: NotOffered,
  id: "youtube::comments::list",
  input: Schema.Struct({ account, video_id: VideoId }),
  output: Schema.Struct({
    comments: Schema.Array(
      Schema.Struct({ author: Schema.String, text: Schema.String })
    ),
  }),
});

const POST_COMMENT = "youtube::comments::create";

export const postComment = defineFunction({
  title: "Write a comment (not offered)",
  ...writes,
  approvalDescribe: describeId({ id: POST_COMMENT }),
  description:
    "Posts a comment on a video in the person's name, for everyone to read, so it is marked to run only on the person's approval of exactly this call. YouTube's API offers it and YouTube (changes) has the permission, but this worker does not post yet, so it refuses with NotOffered first, before any approval is asked for or used, and sends nothing.",
  error: Schema.Union([NotOffered, NeedsPersonApproval]),
  id: POST_COMMENT,
  refuses: "This worker does not post comments yet; YouTube's API offers it.",
  input: takesOnly(
    Schema.Struct({
      account,
      text: Schema.NonEmptyString.annotate({
        description: "The comment, as it will read.",
      }),
      video_id: VideoId,
    })
  ),
  onBehalf: "sends",
  output: Done,
});

/** What the person approving a comment reads; approval-gate calls it. It changes nothing. */
export const describeComment = describeContract(postComment);

const SUPER_CHAT = "youtube::live::super-chat";

export const superChat = defineFunction({
  title: "Send a Super Chat (not offered)",
  ...writes,
  approvalDescribe: describeId({ id: SUPER_CHAT }),
  description:
    "Sends a Super Chat (a paid message) in a live stream's chat. It spends the person's money and speaks to everyone watching, so it is marked to run only on the person's approval of exactly this call; YouTube's API cannot send one, so it refuses with NotOffered first, before any approval is asked for or used, and sends nothing.",
  error: Schema.Union([NotOffered, NeedsPersonApproval]),
  id: SUPER_CHAT,
  refuses:
    "YouTube's API cannot send a Super Chat; the person confirms the payment in Google's own dialog.",
  input: takesOnly(
    Schema.Struct({
      account,
      amount: Amount.annotate({ description: "What to pay, in currency." }),
      currency: Currency,
      text: Schema.NonEmptyString,
      video_id: VideoId,
    })
  ),
  onBehalf: "spends",
  output: Done,
});

/** What the person approving a Super Chat reads; approval-gate calls it. It changes nothing. */
export const describeSuperChat = describeContract(superChat);

const PlaylistId = Id.annotate({
  description: "A playlist's id, as in youtube.com/playlist?list=<id>.",
});
const Privacy = Schema.Literals(["private", "unlisted", "public"]);

export const pauseHistory = defineFunction({
  title: "Pause the watch history (not offered)",
  ...writes,
  description:
    "Pauses or resumes the person's watch history. YouTube's API has no history, so it refuses with NotOffered, naming the signed-in web sessions route.",
  error: NotOffered,
  id: "youtube::history::pause",
  onBehalf: "nobody_else",
  refuses: "YouTube's API cannot read or change the watch history.",
  input: takesOnly(Schema.Struct({ account, paused: Schema.Boolean })),
  output: Done,
});

const CLEAR_HISTORY = "youtube::history::clear";

export const clearHistory = defineFunction({
  title: "Clear the watch history (not offered)",
  ...writes,
  approvalDescribe: describeId({ id: CLEAR_HISTORY }),
  description:
    "Clears the person's whole watch history. YouTube's API has no history, so it refuses with NotOffered, naming the signed-in web sessions route.",
  error: Schema.Union([NotOffered, NeedsPersonApproval]),
  id: CLEAR_HISTORY,
  onBehalf: "deletes_for_good",
  refuses: "YouTube's API cannot read or change the watch history.",
  input: takesOnly(Schema.Struct({ account })),
  output: Done,
});

/** What the person approving it would read; approval-gate calls it. It changes nothing. */
export const describeClearHistory = describeContract(clearHistory);

export const dontRecommend = defineFunction({
  title: "Hide a channel (not offered)",
  ...writes,
  description:
    "Tells YouTube not to recommend a channel to the person. YouTube's API has no feedback on recommendations, so it refuses with NotOffered, naming the signed-in web sessions route.",
  error: NotOffered,
  id: "youtube::channels::dont-recommend",
  onBehalf: "nobody_else",
  refuses:
    "YouTube's API has no feedback on recommendations; the home feed's own menu sends it.",
  input: takesOnly(Schema.Struct({ account, channel_id: ChannelId })),
  output: Done,
});

export const savePlaylist = defineFunction({
  title: "Save someone's playlist (not offered)",
  ...writes,
  description:
    "Saves someone else's playlist to the person's library. YouTube's API keeps no library of others' playlists, so it refuses with NotOffered, naming the signed-in web sessions route.",
  error: NotOffered,
  id: "youtube::playlists::save",
  onBehalf: "nobody_else",
  refuses: "YouTube's API keeps no library of others' playlists.",
  input: takesOnly(Schema.Struct({ account, id: PlaylistId })),
  output: Done,
});

const UPLOAD_VIDEO = "youtube::videos::upload";
const UPDATE_VIDEO = "youtube::videos::update";
const DELETE_VIDEO = "youtube::videos::delete";
const NOT_PUBLISHING =
  "This worker reads and keeps what a person watches; it does not publish or change their own videos.";

export const uploadVideo = defineFunction({
  title: "Upload a video (not offered)",
  ...writes,
  approvalDescribe: describeId({ id: UPLOAD_VIDEO }),
  description:
    "Uploads a video to the person's channel, for others to watch, so it is marked to run only on the person's approval of exactly this call. This worker reads and keeps what a person watches and does not publish their own videos, so it refuses with NotOffered first, naming the Data API's videos.insert, before any approval is asked for or used.",
  error: Schema.Union([NotOffered, NeedsPersonApproval]),
  id: UPLOAD_VIDEO,
  onBehalf: "sends",
  refuses: NOT_PUBLISHING,
  input: takesOnly(
    Schema.Struct({
      account,
      file: Schema.Struct({
        bucket: Schema.String,
        key: Schema.String,
      }).annotate({
        description: "The video file, in iii's storage.",
      }),
      privacy: Schema.optionalKey(Privacy),
      title: Schema.NonEmptyString,
    })
  ),
  output: Schema.Struct({ id: Schema.String }),
});

/** What the person approving an upload reads; approval-gate calls it. It changes nothing. */
export const describeUpload = describeContract(uploadVideo);

export const updateVideo = defineFunction({
  title: "Change your video (not offered)",
  ...writes,
  approvalDescribe: describeId({ id: UPDATE_VIDEO }),
  description:
    "Changes the title, description or privacy of one of the person's own videos, which others watch, so it is marked to run only on the person's approval of exactly this call. This worker does not publish their own videos, so it refuses with NotOffered first, naming the Data API's videos.update, before any approval is asked for or used.",
  error: Schema.Union([NotOffered, NeedsPersonApproval]),
  id: UPDATE_VIDEO,
  onBehalf: "sends",
  refuses: NOT_PUBLISHING,
  input: takesOnly(
    Schema.Struct({
      account,
      description: Schema.optionalKey(Schema.String),
      id: VideoId,
      privacy: Schema.optionalKey(Privacy),
      title: Schema.optionalKey(Schema.NonEmptyString),
    })
  ),
  output: Done,
});

/** What the person approving a change to a video reads; approval-gate calls it. It changes nothing. */
export const describeUpdate = describeContract(updateVideo);

export const deleteVideo = defineFunction({
  title: "Delete your video (not offered)",
  ...writes,
  approvalDescribe: describeId({ id: DELETE_VIDEO }),
  description:
    "Deletes one of the person's own videos, which others watch, so it is marked to run only on the person's approval of exactly this call. This worker does not publish their own videos, so it refuses with NotOffered first, naming the Data API's videos.delete, before any approval is asked for or used.",
  error: Schema.Union([NotOffered, NeedsPersonApproval]),
  id: DELETE_VIDEO,
  input: takesOnly(Schema.Struct({ account, id: VideoId })),
  onBehalf: "sends",
  output: Done,
  refuses: NOT_PUBLISHING,
});

/** What the person approving a deletion reads; approval-gate calls it. It changes nothing. */
export const describeDelete = describeContract(deleteVideo);
