// Accounts, chats, people and Beeper's reminders, through Beeper Desktop's API. Every function
// the hub calls answers only the hub (`fromHub`), which asked the person for a write others see;
// a write does its work in a function of its own below that. The reminders are the person's own.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { Refused } from "messages/backend";
import { fromHub } from "messages/hub-only";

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
import { BACKEND, done, json } from "./client.ts";
import * as c from "./contracts.ts";
import { create, markRead, start, update } from "./contracts.ts";
import { chatPath, INBOX, KIND, note } from "./shared.ts";
import type { In } from "./shared.ts";
import { writeChat } from "./write-chat.ts";

export const accountsLive = implement(c.accounts, () =>
  Effect.gen(function* listingAccounts() {
    yield* fromHub("beeper");
    const all = yield* json(
      { method: "GET", path: "/v1/accounts" },
      Schema.Array(BeeperAccount)
    );
    const accounts = all.map(account);
    yield* note({
      accounts: accounts.length,
      networks: accounts.map((each) => each.network),
    });
    return { accounts };
  })
);

export const chatsLive = implement(c.chats, (input) =>
  Effect.gen(function* listing() {
    yield* fromHub("beeper");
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
          // Only the search path takes filters; the plain list leaves them out.
          inbox:
            filtered && input.inbox !== undefined
              ? INBOX[input.inbox]
              : undefined,
          query: filtered ? input.query : undefined,
          type:
            filtered && input.kind !== undefined ? KIND[input.kind] : undefined,
          unreadOnly: filtered ? input.unread_only : undefined,
        },
      },
      pageOf(BeeperChat)
    );
    yield* note({ chats: page.items.length, filtered });
    return { chats: page.items.map(chat), ...cursors(page) };
  })
);

export const chatLive = implement(c.chat, (input) =>
  Effect.gen(function* gettingChat() {
    yield* fromHub("beeper");
    const found = yield* json(
      {
        method: "GET",
        ...chatPath(input.chat),
        query: { maxParticipantCount: 50 },
      },
      BeeperChat
    );
    return { chat: chat(found) };
  })
);

/** Opens a direct chat, unguarded: only after `fromHub`, with a first message if given. */
const startChat = (input: In<typeof start>) =>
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
        body: given({
          accountID: input.account,
          messageText: input.text,
          // Only what the call gave: a field left out is not a JSON value connect can send.
          user: given({
            email: who.email,
            fullName: who.name,
            id: who.id,
            phoneNumber: who.phone,
            username: who.username,
          }),
        }),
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
  });

export const startLive = implement(start, (input) =>
  Effect.gen(function* startingApproved() {
    yield* fromHub("beeper");
    return yield* startChat(input);
  })
);

/** Creates a group, unguarded: only after `fromHub`. */
const createGroup = (input: In<typeof create>) =>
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
  });

export const createLive = implement(create, (input) =>
  Effect.gen(function* creatingApproved() {
    yield* fromHub("beeper");
    return yield* createGroup(input);
  })
);

// Each PATCHes Beeper's chat: update what the others see (a group's name, description,
// disappearing timer), arrange where the chat sits for the owner alone.
/** Changes what the others in a chat see, unguarded: only after `fromHub`. */
const updateChat = (input: In<typeof update>) =>
  done({
    body: given({
      description: input.description,
      messageExpirySeconds: input.disappearing_seconds,
      title: input.title,
    }),
    method: "PATCH",
    ...chatPath(input.chat),
  });

export const updateLive = implement(update, (input) =>
  Effect.gen(function* updating() {
    yield* fromHub("beeper");
    yield* writeChat(input);
    return yield* updateChat(input);
  })
);

export const arrangeLive = implement(c.arrange, (input) =>
  Effect.gen(function* arranging() {
    yield* fromHub("beeper");
    yield* writeChat(input);
    return yield* done({
      body: given({
        isArchived: input.archived,
        isLowPriority: input.low_priority,
        isMuted: input.muted,
        isPinned: input.pinned,
      }),
      method: "PATCH",
      ...chatPath(input.chat),
    });
  })
);

/** Marks a chat read, up to a message when given, unguarded: only after `fromHub`. */
const markChatRead = (input: In<typeof markRead>) =>
  done({
    body: input.message === undefined ? {} : { messageID: input.message },
    method: "POST",
    params: chatPath(input.chat).params,
    path: `${chatPath(input.chat).path}/read`,
  });

export const markReadLive = implement(markRead, (input) =>
  Effect.gen(function* markingRead() {
    yield* fromHub("beeper");
    yield* writeChat(input);
    return yield* markChatRead(input);
  })
);

export const markUnreadLive = implement(c.markUnread, (input) =>
  Effect.gen(function* markingUnread() {
    yield* fromHub("beeper");
    yield* writeChat(input);
    return yield* done({
      body: {},
      method: "POST",
      params: chatPath(input.chat).params,
      path: `${chatPath(input.chat).path}/unread`,
    });
  })
);

export const peopleLive = implement(c.people, (input) =>
  Effect.gen(function* searchingPeople() {
    yield* fromHub("beeper");
    const { items } = yield* json(
      {
        method: "GET",
        params: { account: input.account },
        path: `/v1/accounts/{account}/contacts`,
        query: { query: input.query },
      },
      Schema.Struct({ items: Schema.Array(User) })
    );
    const people = items.map(person);
    yield* note({ found: people.length });
    return { people };
  })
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
          reminder: given({
            dismissOnIncomingMessage: input.dismiss_on_reply,
            remindAt: input.at,
          }),
        },
        method: "POST",
        params: chatPath(chatId).params,
        path: `${chatPath(chatId).path}/reminders`,
      })
    )
  )
);

export const unremindLive = implement(c.unremind, (input) =>
  beeperChat(input.chat).pipe(
    Effect.flatMap((chatId) =>
      done({
        method: "DELETE",
        params: chatPath(chatId).params,
        path: `${chatPath(chatId).path}/reminders`,
      })
    )
  )
);
