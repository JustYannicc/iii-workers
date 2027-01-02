/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a patron does on patreon.com that reaches other people: comment, edit or delete their own
// comment, like a post or a comment, message a creator, post in a community chat, block someone.
// Each is a write in the person's name of the one class writes.ts describes, marked onBehalf.
// Patreon's API offers none of them: each refuses with NotOffered, naming the route, before its
// handler asks for approval.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { ChatMessage, Comment, Message } from "./reads.ts";
import { REFUSALS } from "./refusals.ts";
import { service } from "./service.ts";
import {
  campaignId,
  cursor,
  limit,
  NextCursor,
  optional,
  PatreonId,
  Refusal,
  inTheirName,
  refusing,
} from "./shapes.ts";

const { account } = service;

const postId = PatreonId.annotate({
  description: "The post, from patreon::posts::list.",
});
const commentId = PatreonId.annotate({
  description: "The person's own comment, from patreon::comments::list.",
});

export const createComment = defineFunction({
  title: "Write a comment (not offered)",
  ...inTheirName("sends", "patreon::comments::create"),
  refuses: REFUSALS.comment.reason,
  description: refusing(
    "Comments under a post, or answers a comment, in the person's name.",
    REFUSALS.comment
  ),
  input: takesOnly(
    Schema.Struct({
      account,
      body: Schema.NonEmptyString,
      post_id: postId,
      reply_to: optional(
        PatreonId,
        "The comment to answer; under the post unless given."
      ),
    })
  ),
  output: Comment,
});

export const updateComment = defineFunction({
  title: "Change your comment (not offered)",
  ...inTheirName("sends", "patreon::comments::update"),
  refuses: REFUSALS.commentChange.reason,
  description: refusing(
    "Changes the words of one of the person's own comments.",
    REFUSALS.commentChange
  ),
  input: takesOnly(
    Schema.Struct({
      account,
      body: Schema.NonEmptyString,
      comment_id: commentId,
    })
  ),
  output: Comment,
});

export const deleteComment = defineFunction({
  title: "Delete your comment (not offered)",
  ...inTheirName("sends", "patreon::comments::delete"),
  refuses: REFUSALS.commentChange.reason,
  description: refusing(
    "Deletes one of the person's own comments.",
    REFUSALS.commentChange
  ),
  input: takesOnly(Schema.Struct({ account, comment_id: commentId })),
  output: Schema.Struct({ comment_id: PatreonId }),
});

export const setLike = defineFunction({
  title: "Like or unlike something (not offered)",
  ...inTheirName("sends", "patreon::likes::set"),
  refuses: REFUSALS.like.reason,
  description: refusing(
    "Likes a post or a comment in the person's name, or takes the like back. The creator sees it.",
    REFUSALS.like
  ),
  input: takesOnly(
    Schema.Struct({
      account,
      comment_id: optional(PatreonId, "The comment; give this or post_id."),
      liked: Schema.Boolean.annotate({
        description: "True to like it, false to take the like back.",
      }),
      post_id: optional(PatreonId, "The post; give this or comment_id."),
    })
  ),
  output: Schema.Struct({ liked: Schema.Boolean }),
});

export const sendMessage = defineFunction({
  title: "Message a creator (not offered)",
  ...inTheirName("sends", "patreon::messages::send"),
  refuses: REFUSALS.message.reason,
  description: refusing(
    "Sends a creator a direct message in the person's name.",
    REFUSALS.message
  ),
  input: takesOnly(
    Schema.Struct({
      account,
      body: Schema.NonEmptyString,
      campaign_id: campaignId,
    })
  ),
  output: Message,
});

export const sendChat = defineFunction({
  title: "Post in a community chat (not offered)",
  ...inTheirName("sends", "patreon::chats::send"),
  refuses: REFUSALS.chat.reason,
  description: refusing(
    "Posts in a creator's community chat in the person's name.",
    REFUSALS.chat
  ),
  input: takesOnly(
    Schema.Struct({
      account,
      body: Schema.NonEmptyString,
      chat_id: PatreonId.annotate({
        description: "The chat, from patreon::chats::list.",
      }),
    })
  ),
  output: ChatMessage,
});

/** Someone the person blocked. */
export const Blocked = Schema.Struct({
  blocked_at: optional(Schema.String, "When they were blocked."),
  name: Schema.String,
  user_id: PatreonId,
});
export type Blocked = typeof Blocked.Type;

export const listBlocks = defineFunction({
  title: "List whom you blocked (not offered)",
  description: refusing("Whom the person blocked on Patreon.", REFUSALS.blocks),
  error: Refusal,
  id: "patreon::blocks::list",
  input: Schema.Struct({ account, cursor, limit }),
  output: Schema.Struct({
    blocked: Schema.Array(Blocked),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

const userId = PatreonId.annotate({
  description: "The Patreon user, as a comment or chat names them.",
});

export const block = defineFunction({
  title: "Block someone (not offered)",
  ...inTheirName("sends", "patreon::blocks::create"),
  refuses: REFUSALS.block.reason,
  description: refusing(
    "Blocks someone, so they can no longer message or reach the person.",
    REFUSALS.block
  ),
  input: takesOnly(Schema.Struct({ account, user_id: userId })),
  output: Blocked,
});

export const unblock = defineFunction({
  title: "Unblock someone (not offered)",
  ...inTheirName("sends", "patreon::blocks::delete"),
  refuses: REFUSALS.block.reason,
  description: refusing("Unblocks someone the person blocked.", REFUSALS.block),
  input: takesOnly(Schema.Struct({ account, user_id: userId })),
  output: Schema.Struct({ user_id: PatreonId }),
});
