/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What this worker stands behind of Slack's objects. Slack sends many more fields; those not
// named here are dropped. Most are optional because Slack leaves them out by kind: a direct
// message has no name, a bot's message no user.
import { Schema } from "effect";

const optional = <S extends Schema.Top>(schema: S, description?: string) =>
  Schema.optionalKey(
    description === undefined ? schema : schema.annotate({ description })
  );

// Slack's ids: a letter for the kind (C channel, G group, D direct message, U or W person) and
// upper-case letters and digits.
const slackId = (description: string) =>
  Schema.String.check(Schema.isPattern(/^[A-Z][A-Z0-9]{2,}$/u)).annotate({
    description,
  });

export const ChannelId = slackId(
  "A conversation's id: C… for a channel, G… for a private group, D… for a direct message."
);
export const UserId = slackId(
  "A person's id in the workspace, such as U0123ABCD."
);
export const Ts = Schema.String.check(Schema.isPattern(/^\d+\.\d+$/u)).annotate(
  {
    description:
      "A message's ts, which is also its id within its conversation, such as 1765180800.123456.",
  }
);

export const File = Schema.Struct({
  id: Schema.String,
  mimetype: optional(Schema.String),
  name: optional(Schema.NullOr(Schema.String)),
  permalink: optional(Schema.String, "Opens the file in Slack."),
  size: optional(Schema.Int, "In bytes."),
  title: optional(Schema.String),
});

export const Reaction = Schema.Struct({
  count: Schema.Int,
  name: Schema.String.annotate({
    description: "The emoji's name, without colons.",
  }),
  users: Schema.Array(Schema.String),
});

export const Message = Schema.Struct({
  bot_id: optional(Schema.NullOr(Schema.String)),
  edited: optional(
    Schema.Struct({ ts: Schema.String, user: optional(Schema.String) })
  ),
  files: optional(Schema.Array(File)),
  latest_reply: optional(Schema.String, "The ts of the thread's newest reply."),
  reactions: optional(Schema.Array(Reaction)),
  reply_count: optional(Schema.Int, "How many replies its thread has."),
  subtype: optional(
    Schema.String,
    "Set for messages that are not plain posts, such as channel_join or bot_message."
  ),
  text: optional(Schema.String),
  thread_ts: optional(
    Schema.String,
    "The ts of the thread's first message, when it is in a thread or starts one."
  ),
  ts: Schema.String,
  user: optional(Schema.String, "Who wrote it."),
});
export type Message = typeof Message.Type;

export const Match = Schema.Struct({
  channel: Schema.Struct({
    id: Schema.String,
    name: optional(Schema.String),
  }),
  permalink: optional(Schema.String),
  text: optional(Schema.String),
  ts: Schema.String,
  user: optional(Schema.NullOr(Schema.String)),
  username: optional(Schema.String),
});

const Text = Schema.Struct({ value: Schema.String });

export const Conversation = Schema.Struct({
  created: optional(Schema.Int, "When it was made, in seconds since 1970."),
  id: Schema.String,
  is_archived: optional(Schema.Boolean),
  is_channel: optional(Schema.Boolean),
  is_group: optional(Schema.Boolean),
  is_im: optional(Schema.Boolean, "A direct message with one person."),
  is_member: optional(Schema.Boolean, "Whether the person is in it."),
  is_mpim: optional(Schema.Boolean, "A direct message with several people."),
  is_private: optional(Schema.Boolean),
  name: optional(Schema.String, "Channels have one; direct messages do not."),
  num_members: optional(Schema.Int),
  purpose: optional(Text),
  topic: optional(Text),
  user: optional(Schema.String, "For a direct message, the other person."),
});

export const User = Schema.Struct({
  deleted: optional(Schema.Boolean, "Deactivated in this workspace."),
  id: Schema.String,
  is_bot: optional(Schema.Boolean),
  name: Schema.String.annotate({ description: "The handle." }),
  profile: optional(
    Schema.Struct({
      display_name: optional(Schema.String),
      email: optional(Schema.String),
      real_name: optional(Schema.String),
      title: optional(Schema.String),
    })
  ),
  real_name: optional(Schema.String),
  tz: optional(Schema.String, "Their time zone, such as Europe/Zurich."),
});

export const NextCursor = Schema.NullOr(Schema.String).annotate({
  description: "Pass as cursor to read the next page; null on the last page.",
});

export const cursor = optional(
  Schema.String,
  "next_cursor of the previous page, to read the page after it."
);

/**
 * How many a page holds when the caller does not say. Sent every time: left to Slack, a thread
 * comes 1000 at a time and the people of a workspace all at once.
 */
export const USUAL_LIMIT = {
  conversations: 100,
  messages: 50,
  users: 100,
} as const;

export const limitUpTo = (maximum: number, usual: number) =>
  optional(
    Schema.Int.check(Schema.isBetween({ maximum, minimum: 1 })),
    `Most to return, ${usual} unless given. Slack may return fewer and still have a next page.`
  );

/** Slack's pages: a cursor in response_metadata, empty or absent on the last page. */
export const paged = {
  response_metadata: Schema.optionalKey(
    Schema.Struct({ next_cursor: Schema.optionalKey(Schema.String) })
  ),
};
export const nextCursor = (answer: {
  readonly response_metadata?: { readonly next_cursor?: string };
}): string | null => {
  const next = answer.response_metadata?.next_cursor;
  return next === undefined || next === "" ? null : next;
};
