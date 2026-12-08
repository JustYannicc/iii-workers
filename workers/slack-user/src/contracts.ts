// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Slack account (one person in one workspace); without it the
// default account is used. Reads are marked readOnly; posting and reacting act in the person's
// name and are not.
import { Schema } from "effect";
import { defineFunction } from "iii-effect";

import { Failure, service } from "./service.ts";
import {
  ChannelId,
  Conversation,
  cursor,
  limitUpTo,
  Match,
  Message,
  NextCursor,
  Ts,
  User,
  UserId,
  USUAL_LIMIT,
} from "./shapes.ts";

export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";
export { Failure, SlackRefused } from "./service.ts";
export { Conversation, Match, Message, User } from "./shapes.ts";

const { account } = service;
const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

const channel = ChannelId;
const Messages = Schema.Struct({
  messages: Schema.Array(Message),
  next_cursor: NextCursor,
});

export const searchMessages = defineFunction({
  description:
    "Searches the messages a Slack account can see, with Slack's search syntax: words, in:#channel, from:@person, during:december, has:link.",
  error: Failure,
  id: "slack-user::messages::search",
  input: Schema.Struct({
    account,
    count: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })),
      "Matches per page, 20 unless given."
    ),
    page: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })),
      "Which page, from 1."
    ),
    query: Schema.NonEmptyString.annotate({
      description: "What to search for, as typed into Slack's search box.",
    }),
    sort: optional(
      Schema.Literals(["score", "timestamp"]),
      "score for the best matches first (the default), timestamp for the newest first."
    ),
  }),
  output: Schema.Struct({
    messages: Schema.Array(Match),
    page: Schema.Int,
    pages: Schema.Int,
    total: Schema.Int.annotate({ description: "Matches in all pages." }),
  }),
  readOnly: true,
});

export const listMessages = defineFunction({
  description:
    "Reads the messages of one Slack conversation, newest first. Replies in threads are not included: read a thread with slack-user::messages::replies.",
  error: Failure,
  id: "slack-user::messages::list",
  input: Schema.Struct({
    account,
    channel,
    cursor,
    latest: optional(Ts, "Only messages before this ts."),
    limit: limitUpTo(200, USUAL_LIMIT.messages),
    oldest: optional(Ts, "Only messages after this ts."),
  }),
  output: Messages,
  readOnly: true,
});

export const listReplies = defineFunction({
  description:
    "Reads one thread of a Slack conversation: its first message, then the replies, oldest first.",
  error: Failure,
  id: "slack-user::messages::replies",
  input: Schema.Struct({
    account,
    channel,
    cursor,
    limit: limitUpTo(200, USUAL_LIMIT.messages),
    ts: Ts.annotate({
      description: "The ts of the thread's first message (its thread_ts).",
    }),
  }),
  output: Messages,
  readOnly: true,
});

export const postMessage = defineFunction({
  description:
    "Posts a message as the person who connected the Slack account, in a conversation or as a reply in a thread. Everyone in that conversation sees it under their name.",
  error: Failure,
  id: "slack-user::messages::post",
  input: Schema.Struct({
    account,
    channel,
    reply_broadcast: optional(
      Schema.Boolean,
      "With thread_ts: also show the reply in the conversation."
    ),
    text: Schema.NonEmptyString.annotate({
      description:
        // check-public: allow-next-line a placeholder address in Slack's link syntax
        "The message, in Slack's mrkdwn: *bold*, _italic_, <https://example.com|a link>, <@U0123ABCD> to mention someone.",
    }),
    thread_ts: optional(
      Ts,
      "Reply in the thread that starts with this message."
    ),
  }),
  output: Schema.Struct({
    channel: Schema.String,
    message: Message,
    ts: Schema.String.annotate({ description: "The new message's ts." }),
  }),
});

export const messagePermalink = defineFunction({
  description: "The address that opens one message in Slack.",
  error: Failure,
  id: "slack-user::messages::permalink",
  input: Schema.Struct({ account, channel, ts: Ts }),
  output: Schema.Struct({ channel: Schema.String, permalink: Schema.String }),
  readOnly: true,
});

export const addReaction = defineFunction({
  description:
    "Reacts to one message with an emoji, as the person who connected the Slack account. Reacting again with the same emoji changes nothing.",
  error: Failure,
  id: "slack-user::reactions::add",
  input: Schema.Struct({
    account,
    channel,
    name: Schema.String.check(
      Schema.isPattern(/^[a-z0-9_+'-]+(?:::skin-tone-[2-6])?$/u)
    ).annotate({
      description:
        "The emoji's name without colons, such as eyes, or thumbsup::skin-tone-3.",
    }),
    ts: Ts.annotate({ description: "The ts of the message to react to." }),
  }),
  output: Schema.Struct({
    channel: Schema.String,
    name: Schema.String,
    ts: Schema.String,
  }),
});

const ConversationType = Schema.Literals([
  "public_channel",
  "private_channel",
  "mpim",
  "im",
]);

export const listConversations = defineFunction({
  description:
    "Lists the conversations of a Slack account: channels, private channels and direct messages the person is in, or every public channel they could join.",
  error: Failure,
  id: "slack-user::conversations::list",
  input: Schema.Struct({
    account,
    cursor,
    exclude_archived: optional(Schema.Boolean, "Leave out archived channels."),
    include_not_joined: optional(
      Schema.Boolean,
      "Also public channels the person has not joined. Without it, only conversations they are in."
    ),
    limit: limitUpTo(999, USUAL_LIMIT.conversations),
    types: optional(
      Schema.Array(ConversationType),
      "Which kinds; all four unless given. mpim is a direct message with several people, im with one."
    ),
  }),
  output: Schema.Struct({
    conversations: Schema.Array(Conversation),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

export const getConversation = defineFunction({
  description:
    "Reads one Slack conversation by its id: its name, topic, purpose and kind.",
  error: Failure,
  id: "slack-user::conversations::get",
  input: Schema.Struct({ account, channel }),
  output: Conversation,
  readOnly: true,
});

export const getUser = defineFunction({
  description:
    "Reads one person of the Slack account's workspace by their id: name, title, time zone, and email address where Slack shares it.",
  error: Failure,
  id: "slack-user::users::get",
  input: Schema.Struct({ account, user: UserId }),
  output: User,
  readOnly: true,
});

export const listUsers = defineFunction({
  description:
    "Lists the people of the Slack account's workspace, bots included.",
  error: Failure,
  id: "slack-user::users::list",
  input: Schema.Struct({
    account,
    cursor,
    limit: limitUpTo(200, USUAL_LIMIT.users),
  }),
  output: Schema.Struct({ next_cursor: NextCursor, users: Schema.Array(User) }),
  readOnly: true,
});

export const findUser = defineFunction({
  description:
    "Finds the person of the Slack account's workspace with an email address. Fails with SlackRefused users_not_found when nobody has it.",
  error: Failure,
  id: "slack-user::users::find",
  input: Schema.Struct({
    account,
    email: Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+$/u)).annotate(
      {
        description: "Their email address.",
      }
    ),
  }),
  output: User,
  readOnly: true,
});
