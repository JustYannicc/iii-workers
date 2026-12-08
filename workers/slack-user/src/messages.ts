// Messages: search, a conversation's history, a thread, posting, links and reactions. Each is one
// Web API method through connect; reads go as GET, writes as POST with a JSON body.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import {
  addReaction,
  listMessages,
  listReplies,
  messagePermalink,
  postMessage,
  searchMessages,
  SlackRefused,
} from "./contracts.ts";
import { ask, note } from "./service.ts";
import { Match, Message, nextCursor, paged, USUAL_LIMIT } from "./shapes.ts";

const History = Schema.Struct({
  ...paged,
  messages: Schema.Array(Message),
});

const Search = Schema.Struct({
  messages: Schema.Struct({
    matches: Schema.Array(Match),
    paging: Schema.Struct({ page: Schema.Int, pages: Schema.Int }),
    total: Schema.Int,
  }),
});

export const searchMessagesLive = implement(searchMessages, (input) =>
  Effect.gen(function* searchMessagesHandler() {
    const log = yield* EvlogLogger;
    const { messages } = yield* ask(
      "search.messages",
      {
        account: input.account,
        method: "GET",
        query: {
          count: input.count,
          page: input.page,
          query: input.query,
          sort: input.sort,
        },
      },
      Search
    );
    log.set({
      slack: { matches: messages.matches.length, total: messages.total },
    });
    return {
      messages: messages.matches,
      page: messages.paging.page,
      pages: messages.paging.pages,
      total: messages.total,
    };
  })
);

const read = (
  method: string,
  input: {
    readonly account?: string | undefined;
    readonly query: Readonly<Record<string, string | number | undefined>>;
  }
) =>
  Effect.gen(function* readHandler() {
    const log = yield* EvlogLogger;
    const answer = yield* ask(
      method,
      { account: input.account, method: "GET", query: input.query },
      History
    );
    log.set({
      slack: { channel: input.query.channel, messages: answer.messages.length },
    });
    return { messages: answer.messages, next_cursor: nextCursor(answer) };
  });

export const listMessagesLive = implement(
  listMessages,
  ({ account, channel, cursor, latest, limit, oldest }) =>
    read("conversations.history", {
      account,
      query: {
        channel,
        cursor,
        latest,
        limit: limit ?? USUAL_LIMIT.messages,
        oldest,
      },
    })
);

export const listRepliesLive = implement(
  listReplies,
  ({ account, channel, cursor, limit, ts }) =>
    read("conversations.replies", {
      account,
      query: { channel, cursor, limit: limit ?? USUAL_LIMIT.messages, ts },
    })
);

const Posted = Schema.Struct({
  channel: Schema.String,
  message: Message,
  ts: Schema.String,
});

export const postMessageLive = implement(
  postMessage,
  ({ account, ...fields }) =>
    Effect.gen(function* postMessageHandler() {
      const log = yield* EvlogLogger;
      const posted = yield* ask(
        "chat.postMessage",
        { account, body: given(fields), method: "POST" },
        Posted
      );
      log.set({ slack: { channel: posted.channel, ts: posted.ts } });
      return posted;
    })
);

export const messagePermalinkLive = implement(
  messagePermalink,
  ({ account, channel, ts }) =>
    note({ channel, ts }).pipe(
      Effect.andThen(
        ask(
          "chat.getPermalink",
          { account, method: "GET", query: { channel, message_ts: ts } },
          Schema.Struct({ channel: Schema.String, permalink: Schema.String })
        )
      )
    )
);

export const addReactionLive = implement(
  addReaction,
  ({ account, channel, name, ts }) =>
    note({ channel, reaction: name, ts }).pipe(
      Effect.andThen(
        ask(
          "reactions.add",
          {
            account,
            body: { channel, name, timestamp: ts },
            method: "POST",
          },
          Schema.Unknown
        )
      ),
      // Already there is what was asked for: a retried call must not fail for having worked.
      Effect.catchIf(
        (failure) =>
          failure instanceof SlackRefused &&
          failure.error === "already_reacted",
        () => Effect.void
      ),
      Effect.as({ channel, name, ts })
    )
);
