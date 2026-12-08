// Conversations and people of the account's workspace. All reads, each one Web API method as GET.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  findUser,
  getConversation,
  getUser,
  listConversations,
  listUsers,
} from "./contracts.ts";
import { ask, note } from "./service.ts";
import {
  Conversation,
  nextCursor,
  paged,
  User,
  USUAL_LIMIT,
} from "./shapes.ts";

// Slack lists only public channels unless told otherwise; a person asking for their conversations
// means their direct messages too.
const EVERY_KIND = ["public_channel", "private_channel", "mpim", "im"] as const;

export const listConversationsLive = implement(listConversations, (input) =>
  Effect.gen(function* listConversationsHandler() {
    const log = yield* EvlogLogger;
    // users.conversations is the person's own; conversations.list every one they may see.
    const method =
      input.include_not_joined === true
        ? "conversations.list"
        : "users.conversations";
    const answer = yield* ask(
      method,
      {
        account: input.account,
        method: "GET",
        query: {
          cursor: input.cursor,
          exclude_archived: input.exclude_archived,
          limit: input.limit ?? USUAL_LIMIT.conversations,
          types: (input.types ?? EVERY_KIND).join(","),
        },
      },
      Schema.Struct({ ...paged, channels: Schema.Array(Conversation) })
    );
    log.set({ slack: { conversations: answer.channels.length, method } });
    return { conversations: answer.channels, next_cursor: nextCursor(answer) };
  })
);

export const getConversationLive = implement(
  getConversation,
  ({ account, channel }) =>
    note({ channel }).pipe(
      Effect.andThen(
        ask(
          "conversations.info",
          { account, method: "GET", query: { channel } },
          Schema.Struct({ channel: Conversation })
        )
      ),
      Effect.map((answer) => answer.channel)
    )
);

const OneUser = Schema.Struct({ user: User });

export const getUserLive = implement(getUser, ({ account, user }) =>
  note({ user }).pipe(
    Effect.andThen(
      ask("users.info", { account, method: "GET", query: { user } }, OneUser)
    ),
    Effect.map((answer) => answer.user)
  )
);

export const findUserLive = implement(findUser, ({ account, email }) =>
  ask(
    "users.lookupByEmail",
    { account, method: "GET", query: { email } },
    OneUser
  ).pipe(
    // The person found, not the address asked for: an address stays out of the logs.
    Effect.tap(({ user }) => note({ user: user.id })),
    Effect.map((answer) => answer.user)
  )
);

export const listUsersLive = implement(
  listUsers,
  ({ account, cursor, limit }) =>
    ask(
      "users.list",
      {
        account,
        method: "GET",
        query: { cursor, limit: limit ?? USUAL_LIMIT.users },
      },
      Schema.Struct({ ...paged, members: Schema.Array(User) })
    ).pipe(
      Effect.tap((answer) => note({ users: answer.members.length })),
      Effect.map((answer) => ({
        next_cursor: nextCursor(answer),
        users: answer.members,
      }))
    )
);
