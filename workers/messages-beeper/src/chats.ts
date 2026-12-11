// Accounts, chats, people and Beeper's reminders, through Beeper Desktop's API.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { Refused } from "messages/backend";

import {
  account,
  BeeperAccount,
  BeeperChat,
  chat,
  cursors,
  pageOf,
  person,
  User,
} from "./beeper.ts";
import { BACKEND, done, json, part } from "./client.ts";
import * as c from "./contracts.ts";
import { chatPath, INBOX, KIND, note } from "./shared.ts";

export const accountsLive = implement(c.accounts, () =>
  json(
    { method: "GET", path: "/v1/accounts" },
    Schema.Array(BeeperAccount)
  ).pipe(
    Effect.map((all) => ({ accounts: all.map(account) })),
    Effect.tap(({ accounts }) =>
      note({
        accounts: accounts.length,
        networks: accounts.map((each) => each.network),
      })
    )
  )
);

export const chatsLive = implement(c.chats, (input) =>
  Effect.gen(function* listing() {
    // Plain listing pages by activity; any filter needs Beeper's chat search.
    const filtered =
      input.query !== undefined ||
      input.inbox !== undefined ||
      input.unread_only !== undefined ||
      input.kind !== undefined;
    const page = yield* json(
      {
        method: "GET",
        path: filtered ? "/v1/chats/search" : "/v1/chats",
        query: {
          accountIDs: input.account,
          cursor: input.cursor,
          direction: input.cursor === undefined ? undefined : "before",
          limit: input.limit ?? 25,
          ...(filtered
            ? {
                inbox:
                  input.inbox === undefined ? undefined : INBOX[input.inbox],
                query: input.query,
                type: input.kind === undefined ? undefined : KIND[input.kind],
                unreadOnly: input.unread_only,
              }
            : {}),
        },
      },
      pageOf(BeeperChat)
    );
    yield* note({ chats: page.items.length, filtered });
    return { chats: page.items.map(chat), ...cursors(page) };
  })
);

export const chatLive = implement(c.chat, ({ chat: id }) =>
  json(
    { method: "GET", path: chatPath(id), query: { maxParticipantCount: 50 } },
    BeeperChat
  ).pipe(Effect.map((found) => ({ chat: chat(found) })))
);

export const startLive = implement(c.start, (input) =>
  Effect.gen(function* starting() {
    const { person: who } = input;
    if (Object.values(who).every((value) => value === undefined)) {
      return yield* new Refused({
        backend: BACKEND,
        reason: "say who to talk to: an id, phone, email or username",
      });
    }
    const started = yield* json(
      {
        body: {
          accountID: input.account,
          user: {
            email: who.email,
            id: who.id,
            fullName: who.name,
            phoneNumber: who.phone,
            username: who.username,
          },
          ...(input.text === undefined ? {} : { messageText: input.text }),
        },
        method: "POST",
        path: "/v1/chats/start",
      },
      Schema.Struct({
        chatID: Schema.String,
        status: Schema.optionalKey(Schema.String),
      })
    );
    yield* note({
      created: started.status === "created",
      first_message: input.text !== undefined,
    });
    return { chat: started.chatID, created: started.status === "created" };
  })
);

export const createLive = implement(c.create, (input) =>
  Effect.gen(function* creating() {
    const created = yield* json(
      {
        body: given({
          accountID: input.account,
          messageText: input.text,
          participantIDs: input.people.map((each) => each.id),
          title: input.title,
          type: "group",
        }),
        method: "POST",
        path: "/v1/chats",
      },
      Schema.Struct({ chatID: Schema.String })
    );
    yield* note({
      first_message: input.text !== undefined,
      people: input.people.length,
    });
    return { chat: created.chatID };
  })
);

export const updateLive = implement(c.update, (input) =>
  done({
    body: given({
      description: input.description,
      isArchived: input.archived,
      isLowPriority: input.low_priority,
      isMuted: input.muted,
      isPinned: input.pinned,
      messageExpirySeconds: input.disappearing_seconds,
      title: input.title,
    }),
    method: "PATCH",
    path: chatPath(input.chat),
  })
);

export const markReadLive = implement(c.markRead, (input) =>
  done({
    body: input.message === undefined ? {} : { messageID: input.message },
    method: "POST",
    path: `${chatPath(input.chat)}/read`,
  })
);

export const markUnreadLive = implement(c.markUnread, (input) =>
  done({ body: {}, method: "POST", path: `${chatPath(input.chat)}/unread` })
);

export const peopleLive = implement(c.people, (input) =>
  json(
    {
      method: "GET",
      path: `/v1/accounts/${part(input.account)}/contacts`,
      query: { query: input.query },
    },
    Schema.Struct({ items: Schema.Array(User) })
  ).pipe(
    Effect.map(({ items }) => ({ people: items.map(person) })),
    Effect.tap(({ people }) => note({ found: people.length }))
  )
);

/** A chat id as messages gave it (`beeper:…`), or as Beeper has it. */
const native = (id: string) =>
  id.startsWith(`${BACKEND}:`) ? id.slice(BACKEND.length + 1) : id;
/** A reminder is Beeper's: a chat of another backend is refused before Beeper is asked. */
const beeperChat = (id: string): Effect.Effect<string, Refused> =>
  /^[a-z][a-z0-9-]{0,30}:/u.test(id) && !id.startsWith(`${BACKEND}:`)
    ? Effect.fail(
        new Refused({
          backend: BACKEND,
          reason: `${id.split(":")[0]} chats have no Beeper reminders`,
        })
      )
    : Effect.succeed(native(id));

export const remindLive = implement(c.remind, (input) =>
  beeperChat(input.chat).pipe(
    Effect.flatMap((chatId) =>
      done({
        body: {
          reminder: {
            remindAt: input.at,
            ...(input.dismiss_on_reply === undefined
              ? {}
              : { dismissOnIncomingMessage: input.dismiss_on_reply }),
          },
        },
        method: "POST",
        path: `${chatPath(chatId)}/reminders`,
      })
    )
  )
);

export const unremindLive = implement(c.unremind, (input) =>
  beeperChat(input.chat).pipe(
    Effect.flatMap((chatId) =>
      done({ method: "DELETE", path: `${chatPath(chatId)}/reminders` })
    )
  )
);
