/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a patron reads on patreon.com that Patreon's API does not give an app: comments, direct
// messages, community chats, what they bought, notifications, finding creators, and the look for
// new posts. Each function has its input and output, and fails with NotOffered naming the route.
import { Schema, Struct } from "effect";
import { defineFunction } from "iii-effect/contract";

import { REFUSALS } from "./refusals.ts";
import { service } from "./service.ts";
import {
  Campaign,
  cursor,
  limit,
  NextCursor,
  optional,
  PatreonId,
  Refusal,
  refusing,
} from "./shapes.ts";

const { account } = service;

const postId = PatreonId.annotate({
  description: "The post, from patreon::posts::list.",
});

/** Someone on Patreon, as a comment or chat shows them. */
const Person = Schema.Struct({
  id: optional(PatreonId, "Their Patreon user id."),
  name: Schema.String,
});

/** A comment under a post. */
export const Comment = Schema.Struct({
  author: Person,
  body: Schema.String,
  created_at: Schema.String,
  id: PatreonId,
  post_id: PatreonId,
  reply_to: optional(PatreonId, "The comment it answers."),
});
export type Comment = typeof Comment.Type;

export const listComments = defineFunction({
  description: refusing(
    "The comments under a post the person can see, oldest first.",
    REFUSALS.comments
  ),
  error: Refusal,
  id: "patreon::comments::list",
  input: Schema.Struct({ account, cursor, limit, post_id: postId }),
  output: Schema.Struct({
    comments: Schema.Array(Comment),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

/** A direct message between the person and a creator. */
export const Message = Schema.Struct({
  body: Schema.String,
  campaign_id: PatreonId,
  from_me: Schema.Boolean.annotate({
    description: "True when the person sent it.",
  }),
  id: PatreonId,
  sent_at: Schema.String,
});
export type Message = typeof Message.Type;

export const listMessages = defineFunction({
  description: refusing(
    "The person's direct messages with creators, newest first.",
    REFUSALS.messages
  ),
  error: Refusal,
  id: "patreon::messages::list",
  input: Schema.Struct({
    account,
    campaign_id: optional(
      PatreonId,
      "Only the conversation with this creator."
    ),
    cursor,
    limit,
  }),
  output: Schema.Struct({
    messages: Schema.Array(Message),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

/** A message in a creator's community chat. */
export const ChatMessage = Schema.Struct({
  author: Person,
  body: Schema.String,
  campaign_id: PatreonId,
  chat: Schema.Struct({ id: PatreonId, name: Schema.String }),
  from_me: Schema.Boolean.annotate({
    description: "True when the person sent it.",
  }),
  id: PatreonId,
  sent_at: Schema.String,
});
export type ChatMessage = typeof ChatMessage.Type;

export const listChats = defineFunction({
  description: refusing(
    "The messages in the community chats of creators the person supports, newest first.",
    REFUSALS.chats
  ),
  error: Refusal,
  id: "patreon::chats::list",
  input: Schema.Struct({
    account,
    campaign_id: optional(PatreonId, "Only this creator's chats."),
    chat_id: optional(PatreonId, "Only this chat."),
    cursor,
    limit,
  }),
  output: Schema.Struct({
    messages: Schema.Array(ChatMessage),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

/** Something bought in a creator's shop. */
export const Purchase = Schema.Struct({
  amount_cents: Schema.Int,
  campaign_id: PatreonId,
  currency: Schema.String,
  id: PatreonId,
  purchased_at: Schema.String,
  title: Schema.String,
  url: optional(Schema.String, "Where to open it on patreon.com."),
});
export type Purchase = typeof Purchase.Type;

export const listPurchases = defineFunction({
  description: refusing(
    "What the person bought in creators' shops, newest first.",
    REFUSALS.purchases
  ),
  error: Refusal,
  id: "patreon::purchases::list",
  input: Schema.Struct({ account, cursor, limit }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    purchases: Schema.Array(Purchase),
  }),
  readOnly: true,
});

/** One of the person's notifications on Patreon. */
export const Notification = Schema.Struct({
  at: Schema.String,
  id: PatreonId,
  kind: Schema.String.annotate({
    description: "Patreon's word for it, such as a new post or a reply.",
  }),
  read: Schema.Boolean,
  text: Schema.String,
  url: optional(Schema.String, "What it points at on patreon.com."),
});
export type Notification = typeof Notification.Type;

export const listNotifications = defineFunction({
  description: refusing(
    "The person's Patreon notifications, newest first.",
    REFUSALS.notifications
  ),
  error: Refusal,
  id: "patreon::notifications::list",
  input: Schema.Struct({ account, cursor, limit }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    notifications: Schema.Array(Notification),
  }),
  readOnly: true,
});

export const searchCreators = defineFunction({
  description: refusing(
    "Creators on Patreon whose name or page matches the words.",
    REFUSALS.creators
  ),
  error: Refusal,
  id: "patreon::creators::search",
  input: Schema.Struct({
    account,
    cursor,
    limit,
    query: Schema.NonEmptyString.annotate({
      description: "What to look for, such as a creator's name.",
    }),
  }),
  output: Schema.Struct({
    creators: Schema.Array(
      Campaign.mapFields(
        Struct.pick([
          "creation_name",
          "id",
          "image_small_url",
          "is_nsfw",
          "name",
          "patron_count",
          "url",
        ])
      )
    ),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

export const checkPosts = defineFunction({
  description: refusing(
    "Looks for new posts from the creators the person supports and raises patreon::on-post for each.",
    REFUSALS.postsCheck
  ),
  error: Refusal,
  id: "patreon::posts::check",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    posts: Schema.Int.annotate({ description: "New posts found." }),
    raised: Schema.Int.annotate({ description: "Events raised." }),
  }),
});
