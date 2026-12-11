// What a person does in YouTube's own app that this worker does not reach, each with its function
// so the gap is visible and a caller learns why: memberships, the bell on a subscription, the home
// feed, "not interested", "don't recommend channel", notifications, comments, Super Chat, pausing
// and clearing the history, saving someone else's playlist, and the person's own videos. Each
// refuses with NotOffered, naming the route that reaches it. Commenting speaks to other people,
// and memberships and Super Chat spend money: those three are writes served under the guard and
// held for a person's approval of exactly that call (approval.ts).
import { Id } from "connect/service";
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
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

export const joinMembership = defineFunction({
  ...writes,
  description:
    "Joins a channel's paid membership, at a tier. It spends the person's money, so it is a write held for their approval of exactly this call; YouTube's API cannot join one, so it refuses with NotOffered first, before any approval is asked for or used.",
  error: NotOffered,
  id: "youtube::memberships::join",
  input: Schema.Struct({
    account,
    channel_id: ChannelId,
    tier: Schema.NonEmptyString.annotate({
      description: "The tier's name, as the channel's join page shows it.",
    }),
  }),
  output: Done,
});

export const setBell = defineFunction({
  ...writes,
  description:
    "Sets the bell on a subscription: all, personalized or none. YouTube's API has no bell, so it refuses with NotOffered, naming the signed-in web sessions route.",
  error: NotOffered,
  id: "youtube::subscriptions::bell",
  input: Schema.Struct({
    account,
    channel_id: ChannelId,
    bell: Schema.Literals(["all", "personalized", "none"]),
  }),
  output: Done,
});

export const homeFeed = defineFunction({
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
  ...writes,
  description:
    "Tells YouTube the person is not interested in a recommended video. YouTube's API has no such feedback, so it refuses with NotOffered, naming the signed-in web sessions route.",
  error: NotOffered,
  id: "youtube::videos::not-interested",
  input: Schema.Struct({ account, id: VideoId }),
  output: Done,
});

export const listNotifications = defineFunction({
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
  ...reads,
  description:
    "The comments on a video. Under a person's sign-in, YouTube's API reads comments only with the youtube.force-ssl scope, which also allows posting, editing and deleting comments and captions; this worker does not ask for it, so it refuses with NotOffered.",
  error: NotOffered,
  id: "youtube::comments::list",
  input: Schema.Struct({ account, video_id: VideoId }),
  output: Schema.Struct({
    comments: Schema.Array(
      Schema.Struct({ author: Schema.String, text: Schema.String })
    ),
  }),
});

export const postComment = defineFunction({
  ...writes,
  description:
    "Posts a comment on a video in the person's name, for everyone to read, so it is a write held for their approval of exactly this call. YouTube's API posts only under the youtube.force-ssl scope, which this worker does not ask for, so it refuses with NotOffered first, before any approval is asked for or used.",
  error: NotOffered,
  id: "youtube::comments::create",
  input: Schema.Struct({
    account,
    text: Schema.NonEmptyString.annotate({
      description: "The comment, as it will read.",
    }),
    video_id: VideoId,
  }),
  output: Done,
});

export const superChat = defineFunction({
  ...writes,
  description:
    "Sends a Super Chat (a paid message) in a live stream's chat. It spends the person's money and speaks to everyone watching, so it is a write held for their approval of exactly this call; YouTube's API cannot send one, so it refuses with NotOffered first, before any approval is asked for or used.",
  error: NotOffered,
  id: "youtube::live::super-chat",
  input: Schema.Struct({
    account,
    amount: Schema.Finite.check(Schema.isGreaterThan(0)).annotate({
      description: "What to pay, in currency.",
    }),
    currency: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/u)).annotate({
      description: "An ISO 4217 code, such as USD.",
    }),
    text: Schema.NonEmptyString,
    video_id: VideoId,
  }),
  output: Done,
});

const PlaylistId = Id.annotate({
  description: "A playlist's id, as in youtube.com/playlist?list=<id>.",
});
const Privacy = Schema.Literals(["private", "unlisted", "public"]);

export const pauseHistory = defineFunction({
  ...writes,
  description:
    "Pauses or resumes the person's watch history. YouTube's API has no history, so it refuses with NotOffered, naming the signed-in web sessions route.",
  error: NotOffered,
  id: "youtube::history::pause",
  input: Schema.Struct({ account, paused: Schema.Boolean }),
  output: Done,
});

export const clearHistory = defineFunction({
  ...writes,
  description:
    "Clears the person's whole watch history. YouTube's API has no history, so it refuses with NotOffered, naming the signed-in web sessions route.",
  error: NotOffered,
  id: "youtube::history::clear",
  input: Schema.Struct({ account }),
  output: Done,
});

export const dontRecommend = defineFunction({
  ...writes,
  description:
    "Tells YouTube not to recommend a channel to the person. YouTube's API has no feedback on recommendations, so it refuses with NotOffered, naming the signed-in web sessions route.",
  error: NotOffered,
  id: "youtube::channels::dont-recommend",
  input: Schema.Struct({ account, channel_id: ChannelId }),
  output: Done,
});

export const savePlaylist = defineFunction({
  ...writes,
  description:
    "Saves someone else's playlist to the person's library. YouTube's API keeps no library of others' playlists, so it refuses with NotOffered, naming the signed-in web sessions route.",
  error: NotOffered,
  id: "youtube::playlists::save",
  input: Schema.Struct({ account, id: PlaylistId }),
  output: Done,
});

export const uploadVideo = defineFunction({
  ...writes,
  description:
    "Uploads a video to the person's channel. This worker reads and keeps what a person watches and does not publish their own videos, so it refuses with NotOffered, naming the Data API's videos.insert.",
  error: NotOffered,
  id: "youtube::videos::upload",
  input: Schema.Struct({
    account,
    file: Schema.Struct({ bucket: Schema.String, key: Schema.String }).annotate(
      {
        description: "The video file, in iii's storage.",
      }
    ),
    privacy: Schema.optionalKey(Privacy),
    title: Schema.NonEmptyString,
  }),
  output: Schema.Struct({ id: Schema.String }),
});

export const updateVideo = defineFunction({
  ...writes,
  description:
    "Changes the title, description or privacy of one of the person's own videos. This worker does not publish their own videos, so it refuses with NotOffered, naming the Data API's videos.update.",
  error: NotOffered,
  id: "youtube::videos::update",
  input: Schema.Struct({
    account,
    description: Schema.optionalKey(Schema.String),
    id: VideoId,
    privacy: Schema.optionalKey(Privacy),
    title: Schema.optionalKey(Schema.NonEmptyString),
  }),
  output: Done,
});

export const deleteVideo = defineFunction({
  ...writes,
  description:
    "Deletes one of the person's own videos. This worker does not publish their own videos, so it refuses with NotOffered, naming the Data API's videos.delete.",
  error: NotOffered,
  id: "youtube::videos::delete",
  input: Schema.Struct({ account, id: VideoId }),
  output: Done,
});
