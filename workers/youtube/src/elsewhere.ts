// The functions of elsewhere.contracts.ts: each refuses with NotOffered, naming the route that
// reaches what it does. The three that speak to other people or spend money (`held`) are served
// under the guard (functions.ts) and refuse first, before any approval is asked for or used
// (approval.ts).
import { implement } from "iii-effect";

import {
  clearHistory,
  deleteVideo,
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
import { refuse, WEB_SESSION } from "./failures.ts";

// Under a person's sign-in the Data API reads comments only with this scope, which also allows
// posting, editing and deleting comments and captions; the worker does not ask for it.
// https://developers.google.com/youtube/v3/docs/commentThreads/list
const FORCE_SSL =
  "YouTube's API under the https://www.googleapis.com/auth/youtube.force-ssl scope, added to the YouTube services' scopes and signed in again; this worker asks for youtube.readonly and youtube only.";

// The person's own videos: the Data API publishes them, a part of YouTube this worker leaves out.
const PUBLISHING =
  "YouTube's Data API calls for the person's own videos (videos.insert, with its own bucket of 100 a day and the file from iii's storage; videos.update; videos.delete), which this worker does not make.";
const NOT_PUBLISHING =
  "This worker reads and keeps what a person watches; it does not publish or change their own videos.";

const refusing = (capability: string, reason: string, route: string) => () =>
  refuse({ capability, reason, route });

export const listMembershipsLive = implement(
  listMemberships,
  refusing(
    "listing the person's channel memberships",
    "YouTube's API lists a channel's members to its owner only, never a member's own memberships.",
    WEB_SESSION
  )
);

export const setBellLive = implement(
  setBell,
  refusing(
    "setting the bell on a subscription",
    "YouTube's API has no notification setting for a subscription.",
    WEB_SESSION
  )
);

export const homeFeedLive = implement(
  homeFeed,
  refusing(
    "reading the home feed",
    "YouTube's API has had no recommendations for a person since 2016.",
    WEB_SESSION
  )
);

export const notInterestedLive = implement(
  notInterested,
  refusing(
    "telling YouTube a video is not interesting",
    "YouTube's API has no feedback on recommendations; the home feed's own menu sends it.",
    WEB_SESSION
  )
);

export const dontRecommendLive = implement(
  dontRecommend,
  refusing(
    "telling YouTube not to recommend a channel",
    "YouTube's API has no feedback on recommendations; the home feed's own menu sends it.",
    WEB_SESSION
  )
);

export const listNotificationsLive = implement(
  listNotifications,
  refusing(
    "reading the person's notifications",
    "YouTube's API has no notifications.",
    WEB_SESSION
  )
);

export const listCommentsLive = implement(
  listComments,
  refusing(
    "reading a video's comments",
    "Under a person's sign-in, YouTube's API reads comments only with a scope that also allows writing them, which this worker does not ask for.",
    FORCE_SSL
  )
);

export const pauseHistoryLive = implement(
  pauseHistory,
  refusing(
    "pausing or resuming the watch history",
    "YouTube's API cannot read or change the watch history.",
    WEB_SESSION
  )
);

export const clearHistoryLive = implement(
  clearHistory,
  refusing(
    "clearing the watch history",
    "YouTube's API cannot read or change the watch history.",
    WEB_SESSION
  )
);

export const savePlaylistLive = implement(
  savePlaylist,
  refusing(
    "saving someone else's playlist to the library",
    "YouTube's API keeps no library of others' playlists.",
    WEB_SESSION
  )
);

export const uploadVideoLive = implement(
  uploadVideo,
  refusing("uploading a video", NOT_PUBLISHING, PUBLISHING)
);

export const updateVideoLive = implement(
  updateVideo,
  refusing(
    "changing one of the person's own videos",
    NOT_PUBLISHING,
    PUBLISHING
  )
);

export const deleteVideoLive = implement(
  deleteVideo,
  refusing(
    "deleting one of the person's own videos",
    NOT_PUBLISHING,
    PUBLISHING
  )
);

// Held: no route reaches them, so each refuses before any approval is asked for or used.

export const postCommentLive = implement(
  postComment,
  refusing(
    "posting a comment",
    "Under a person's sign-in, YouTube's API posts comments only with a scope this worker does not ask for.",
    FORCE_SSL
  )
);

export const joinMembershipLive = implement(
  joinMembership,
  refusing(
    "joining a channel's paid membership",
    "YouTube's API cannot join one; the person confirms the payment in Google's own dialog.",
    WEB_SESSION
  )
);

export const superChatLive = implement(
  superChat,
  refusing(
    "sending a Super Chat",
    "YouTube's API cannot send a paid message; the person confirms the payment in Google's own dialog.",
    WEB_SESSION
  )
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
  savePlaylistLive,
  uploadVideoLive,
  updateVideoLive,
  deleteVideoLive,
] as const;

/** Speaks to other people or spends money: served under the guard. */
export const held = [
  postCommentLive,
  joinMembershipLive,
  superChatLive,
] as const;
