// The functions of elsewhere.contracts.ts: each refuses with NotOffered, naming the route that
// reaches what it does. A write says why in its contract (`refuses`) and is served by
// person-approval's `refusing`; a read takes no `refuses`, and `onAnotherRoute` serves it. The calls that send something in the person's name or spend their money
// (`held`) are marked for the person's approval of exactly that call (person-approval) and refuse
// first; their describe functions say what each would do, from which account, for how much.
import { implement } from "iii-effect";
import { implementDescription, refusing } from "person-approval";

import {
  clearHistory,
  describeClearHistory,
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
import { notOffered, refuse, WEB_SESSION } from "./failures.ts";

/** The account a call acts for, as the person approving it reads it. */
export const accountWords = (account: string | undefined) =>
  account === undefined ? "the default account" : `account ${account}`;

// Under a person's sign-in the Data API reads and posts comments only with this scope. YouTube
// (changes) asks for it; the calls themselves are not built.
// https://developers.google.com/youtube/v3/docs/commentThreads/list
const FORCE_SSL =
  "YouTube itself, or YouTube's API under the https://www.googleapis.com/auth/youtube.force-ssl scope, which YouTube (changes) asks for, once this worker makes the call.";

// The person's own videos: the Data API publishes them, a part of YouTube this worker leaves out.
const PUBLISHING =
  "YouTube's Data API calls for the person's own videos (videos.insert, with its own bucket of 100 a day and the file from iii's storage; videos.update; videos.delete), which this worker does not make.";
const NOT_PUBLISHING =
  "This worker reads and keeps what a person watches; it does not publish or change their own videos.";

/** A read's handler: the refusal, with `youtube.refused` on the wide event. */
const onAnotherRoute =
  (capability: string, reason: string, route: string) => () =>
    refuse({ capability, reason, route });

export const listMembershipsLive = implement(
  listMemberships,
  onAnotherRoute(
    "listing the person's channel memberships",
    "YouTube's API lists a channel's members to its owner only, never a member's own memberships.",
    WEB_SESSION
  )
);

export const setBellLive = implement(
  setBell,
  refusing(setBell, () =>
    notOffered({
      capability: "setting the bell on a subscription",
      reason: "YouTube's API has no notification setting for a subscription.",
      route: WEB_SESSION,
    })
  )
);

export const homeFeedLive = implement(
  homeFeed,
  onAnotherRoute(
    "reading the home feed",
    "YouTube's API has had no recommendations for a person since 2016.",
    WEB_SESSION
  )
);

export const notInterestedLive = implement(
  notInterested,
  refusing(notInterested, () =>
    notOffered({
      capability: "telling YouTube a video is not interesting",
      reason:
        "YouTube's API has no feedback on recommendations; the home feed's own menu sends it.",
      route: WEB_SESSION,
    })
  )
);

export const dontRecommendLive = implement(
  dontRecommend,
  refusing(dontRecommend, () =>
    notOffered({
      capability: "telling YouTube not to recommend a channel",
      reason:
        "YouTube's API has no feedback on recommendations; the home feed's own menu sends it.",
      route: WEB_SESSION,
    })
  )
);

export const listNotificationsLive = implement(
  listNotifications,
  onAnotherRoute(
    "reading the person's notifications",
    "YouTube's API has no notifications.",
    WEB_SESSION
  )
);

export const listCommentsLive = implement(
  listComments,
  onAnotherRoute(
    "reading a video's comments",
    "YouTube's API offers it and YouTube (changes) has the permission, but this worker does not read comments yet.",
    FORCE_SSL
  )
);

export const pauseHistoryLive = implement(
  pauseHistory,
  refusing(pauseHistory, () =>
    notOffered({
      capability: "pausing or resuming the watch history",
      reason: "YouTube's API cannot read or change the watch history.",
      route: WEB_SESSION,
    })
  )
);

export const clearHistoryLive = implement(
  clearHistory,
  refusing(clearHistory, () =>
    notOffered({
      capability: "clearing the watch history",
      reason: "YouTube's API cannot read or change the watch history.",
      route: WEB_SESSION,
    })
  )
);

export const describeClearHistoryLive = implementDescription(
  describeClearHistory,
  ({ account }: typeof clearHistory.input.Type) =>
    `Clear the whole YouTube watch history of ${accountWords(account)} for good`
);

export const savePlaylistLive = implement(
  savePlaylist,
  refusing(savePlaylist, () =>
    notOffered({
      capability: "saving someone else's playlist to the library",
      reason: "YouTube's API keeps no library of others' playlists.",
      route: WEB_SESSION,
    })
  )
);

// The person's own videos are seen by others (onBehalf "sends"): marked for the person's approval
// of exactly that call, and each refuses first, as this worker does not publish.
export const uploadVideoLive = implement(
  uploadVideo,
  refusing(uploadVideo, () =>
    notOffered({
      capability: "uploading a video",
      reason: NOT_PUBLISHING,
      route: PUBLISHING,
    })
  )
);

export const describeUploadLive = implementDescription(
  describeUpload,
  ({ account, privacy, title }: typeof uploadVideo.input.Type) =>
    `Upload a video titled ${title} to the YouTube channel of ${accountWords(account)}, ${privacy ?? "private"}`
);

export const updateVideoLive = implement(
  updateVideo,
  refusing(updateVideo, () =>
    notOffered({
      capability: "changing one of the person's own videos",
      reason: NOT_PUBLISHING,
      route: PUBLISHING,
    })
  )
);

export const describeUpdateLive = implementDescription(
  describeUpdate,
  ({ account, id, privacy, title }: typeof updateVideo.input.Type) =>
    `Change YouTube video ${id} of ${accountWords(account)}${title === undefined ? "" : `, titled ${title}`}${privacy === undefined ? "" : `, made ${privacy}`}`
);

export const deleteVideoLive = implement(
  deleteVideo,
  refusing(deleteVideo, () =>
    notOffered({
      capability: "deleting one of the person's own videos",
      reason: NOT_PUBLISHING,
      route: PUBLISHING,
    })
  )
);

export const describeDeleteLive = implementDescription(
  describeDelete,
  ({ account, id }: typeof deleteVideo.input.Type) =>
    `Delete YouTube video ${id} from the channel of ${accountWords(account)}`
);

// Held: no route reaches them, so each refuses, with its route, and uses no approval.

// Each call that sends or spends only refuses and asks approval-gate nothing itself. The gate can
// still have asked the person about it first; their yes then changes nothing.
const COMMENTING = {
  capability: "posting a comment",
  reason:
    "YouTube's API offers it and YouTube (changes) has the permission, but this worker does not post comments yet.",
  route: FORCE_SSL,
};

export const postCommentLive = implement(
  postComment,
  refusing(postComment, () => notOffered(COMMENTING))
);

/** What the person approving a comment reads: where, from which account, the words. */
export const describeCommentLive = implementDescription(
  describeComment,
  ({ account, text, video_id }: typeof postComment.input.Type) =>
    `Post a comment on YouTube video ${video_id} from ${accountWords(account)}, for everyone to read: ${text}`
);

const JOINING = {
  capability: "joining a channel's paid membership",
  reason:
    "YouTube's API cannot join one; the person confirms the payment in Google's own dialog.",
  route: WEB_SESSION,
};

export const joinMembershipLive = implement(
  joinMembership,
  refusing(joinMembership, () => notOffered(JOINING))
);

/** What the person approving a membership reads: which channel and tier, from which account, for how much. */
export const describeMembershipLive = implementDescription(
  describeMembership,
  ({
    account,
    amount,
    channel_id,
    currency,
    tier,
  }: typeof joinMembership.input.Type) =>
    `Join the ${tier} membership of YouTube channel ${channel_id} from ${accountWords(account)}, for ${amount} ${currency} a month`
);

const PAYING = {
  capability: "sending a Super Chat",
  reason:
    "YouTube's API cannot send a paid message; the person confirms the payment in Google's own dialog.",
  route: WEB_SESSION,
};

export const superChatLive = implement(
  superChat,
  refusing(superChat, () => notOffered(PAYING))
);

/** What the person approving a Super Chat reads: where, from which account, how much, the words. */
export const describeSuperChatLive = implementDescription(
  describeSuperChat,
  ({
    account,
    amount,
    currency,
    text,
    video_id,
  }: typeof superChat.input.Type) =>
    `Send a Super Chat of ${amount} ${currency} in the live chat of YouTube video ${video_id} from ${accountWords(account)}, saying: ${text}`
);

export const elsewhere = [
  listMembershipsLive,
  setBellLive,
  homeFeedLive,
  notInterestedLive,
  dontRecommendLive,
  listNotificationsLive,
  listCommentsLive,
  pauseHistoryLive,
  clearHistoryLive,
  describeClearHistoryLive,
  savePlaylistLive,
] as const;

/** Sends in the person's name or spends their money: marked for the person's approval; refuses first. */
export const held = [
  postCommentLive,
  describeCommentLive,
  joinMembershipLive,
  describeMembershipLive,
  superChatLive,
  describeSuperChatLive,
  uploadVideoLive,
  describeUploadLive,
  updateVideoLive,
  describeUpdateLive,
  deleteVideoLive,
  describeDeleteLive,
] as const;
