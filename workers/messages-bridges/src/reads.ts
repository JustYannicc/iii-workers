import { Effect } from "effect";
import { implement } from "iii-effect";
import { displayName, hasMedia, Refused } from "messages/backend";
import type { Chat, Message, Person } from "messages/backend";
import { fromHub } from "messages/hub-only";

import { searchPeople } from "./bridges.ts";
// What the hub reads through the homeserver and the bridges: accounts, chats, a chat's history,
// one message, search, people, and an attachment's bytes. Each answers only the hub (`fromHub`).
import type { Building } from "./building.ts";
import { pageOfChats } from "./chat-pages.ts";
import {
  accounts,
  attachment,
  chat,
  chats,
  get,
  list,
  people,
  search,
} from "./contracts.ts";
import { reportHealthOf } from "./health.ts";
import {
  attachmentParts,
  contentOf,
  isEdit,
  messageOf,
  pageOf,
  relation,
} from "./history-map.ts";
import { BACKEND } from "./http.ts";
import { bridgeOf, Machine } from "./machine.ts";
import {
  download,
  editsOf,
  event,
  messages,
  reactionsTo,
  searchRooms,
} from "./matrix.ts";
import type { RoomEvent } from "./matrix.ts";
import { accountOf, chatOf, namesOf } from "./portals.ts";
import { settings } from "./settings.ts";
import {
  changedSince,
  everyKeptLogin,
  keptAccount,
  keptAccountIn,
  loginsByNetwork,
  note,
  onePortal,
  onePortalWith,
  portalOf,
  refuse,
  silentNetworks,
  snapshot,
  snapshotNow,
  unconnectedNetworks,
} from "./shared.ts";
import type { Portal } from "./shared.ts";

type Page = typeof chats.output.Type;
type History = typeof list.output.Type;
type Found = typeof search.output.Type;
type Bytes = typeof attachment.output.Type;

/** How many messages a page of history holds. */
const PAGE = 30;

const lastOf = (portal: Portal) => {
  const newest = portal.joined.timeline?.events.at(-1);
  return newest === undefined
    ? undefined
    : messageOf(
        {
          account: portal.account,
          names: namesOf(portal.joined.state?.events ?? []),
          room: portal.id,
          self: portal.self,
        },
        newest
      );
};

const chatOfPortal = (portal: Portal): Chat =>
  chatOf({ ...portal, last: lastOf(portal) });

export const accountsLive = implement(accounts, () =>
  Effect.gen(function* listing() {
    yield* fromHub("bridges");
    // Only the logins an account here keeps: a found one is never offered to the hub.
    const { all, answered, silent, unanswered, unconnected } =
      yield* everyKeptLogin;
    // A status read: connect is told of each kept account whose login changed.
    yield* reportHealthOf(all);
    yield* note({ unanswered });
    return {
      accounts: answered.flatMap(({ bridge, logins }) =>
        logins.map((login) => accountOf(bridge.network, login))
      ),
      ...silentNetworks(silent),
      ...unconnectedNetworks(unconnected),
    };
  })
);

const matches = (each: Chat, query: string) => {
  const words = query.toLowerCase();
  return (
    each.title.toLowerCase().includes(words) ||
    each.participants.some(
      (person) => person.name?.toLowerCase().includes(words) === true
    )
  );
};

export const chatsLive = implement(chats, (input) =>
  Effect.gen(function* listing() {
    yield* fromHub("bridges");
    const { user } = yield* Machine;
    const logins = yield* loginsByNetwork;
    // An account named must be one kept here: a found login's is refused as never given out.
    if (input.account !== undefined) {
      yield* keptAccountIn(input.account, logins);
    }
    const missing = {
      ...(input.account === undefined && silentNetworks(logins.silent)),
      ...unconnectedNetworks(logins.unconnected, input.account),
    };
    // Matrix keeps no archive or low-priority inbox for these chats: those inboxes are empty.
    if (input.inbox === "archive" || input.inbox === "low_priority") {
      return { chats: [], has_more: false, ...missing };
    }
    const { rooms, token } = yield* snapshotNow;
    const every = Object.entries(rooms).flatMap(([id, joined]) => {
      const portal = portalOf(id, joined, logins, user);
      return portal === undefined ? [] : [chatOfPortal(portal)];
    });
    const chosen = every.filter(
      (each) =>
        (input.account === undefined || each.account === input.account) &&
        (input.kind === undefined || each.kind === input.kind) &&
        (input.unread_only !== true || each.unread_count > 0) &&
        (input.query === undefined || matches(each, input.query))
    );
    const page = yield* pageOfChats(
      chosen,
      { cursor: input.cursor, most: input.limit ?? 25 },
      { changedSince, token }
    );
    yield* note({ chats: page.chats.length, rooms: Object.keys(rooms).length });
    const answer: Building<Page> = {
      chats: page.chats,
      has_more: page.older !== undefined,
      ...missing,
    };
    if (page.older !== undefined) {
      answer.older = page.older;
    }
    return answer;
  })
);

export const chatLive = implement(chat, (input) =>
  Effect.gen(function* getting() {
    yield* fromHub("bridges");
    const portal = yield* onePortal(input.chat);
    yield* note({ network: portal.info.network });
    return { chat: chatOfPortal(portal) };
  })
);

export const listLive = implement(list, (input) =>
  Effect.gen(function* listing() {
    yield* fromHub("bridges");
    const portal = yield* onePortal(input.chat);
    const newer = input.direction === "newer" && input.cursor !== undefined;
    const page = yield* messages(input.chat, {
      dir: newer ? "f" : "b",
      from: input.cursor,
      limit: PAGE,
    });
    const shown = pageOf(
      {
        account: portal.account,
        names: namesOf(page.state ?? []),
        room: input.chat,
        self: portal.self,
      },
      page.chunk
    );
    // Back in time, `end` goes further back and `start` forward; paging forward, the other way.
    const [older, ahead] = newer
      ? [page.start, page.end]
      : [page.end, page.start];
    const more = (newer ? ahead : older) !== undefined && page.chunk.length > 0;
    yield* note({ listed: shown.length, network: portal.info.network });
    const answer: Building<History> = {
      has_more: more,
      messages: shown,
    };
    if (older !== undefined) {
      answer.older = older;
    }
    if (ahead !== undefined) {
      answer.newer = ahead;
    }
    return answer;
  })
);

export const getLive = implement(get, (input) =>
  Effect.gen(function* getting() {
    yield* fromHub("bridges");
    const portal = yield* onePortal(input.chat);
    const found = yield* event(input.chat, input.message);
    if (found.type !== "m.room.message" && found.type !== "m.sticker") {
      return yield* new Refused({
        backend: BACKEND,
        reason: "that event is not a message",
        status: 404,
      });
    }
    const names = namesOf(portal.joined.state?.events ?? []);
    const seen = {
      account: portal.account,
      names,
      room: input.chat,
      self: portal.self,
    };
    // As messages::list gives it, since the hub keeps what comes back: as it reads now, though the
    // homeserver need not put the newest edit beside it, and with its reactions.
    const [edits, reactions] = yield* Effect.all(
      [
        editsOf(input.chat, input.message),
        reactionsTo(input.chat, input.message),
      ],
      { concurrency: 2 }
    );
    const [message] = pageOf(seen, [found, ...edits.chunk, ...reactions.chunk]);
    return { message: message ?? messageOf(seen, found) };
  })
);

/** Whether a message was sent by whom the search's `from` names: me, others, or a person's id. */
const sentBy = (each: Message, from: string | undefined) => {
  if (from === undefined) {
    return true;
  }
  if (from === "me") {
    return each.from_me;
  }
  if (from === "others") {
    return !each.from_me;
  }
  return each.sender.id === from;
};

/** A message and its newest edits; nothing when it is gone. */
const withEdits = (room: string, id: string) =>
  Effect.all([event(room, id), editsOf(room, id)]).pipe(
    Effect.map(([message, { chunk }]) => [message, ...chunk]),
    Effect.catchIf(
      (error) => error._tag === "Refused" && error.status === 404,
      () => Effect.succeed([])
    )
  );

/**
 * What a search found in one chat, as messages. Words an edit brought in are found in the edit;
 * what is shown is the message it changed, as it reads now.
 */
const foundIn = (
  room: string,
  { account, joined, self }: Portal,
  hits: readonly RoomEvent[]
) =>
  Effect.gen(function* mapping() {
    const changed = new Set(
      hits.flatMap((hit) => (isEdit(hit) ? (relation(hit).target ?? []) : []))
    );
    const edited = yield* Effect.forEach(changed, (id) => withEdits(room, id), {
      concurrency: 4,
    });
    const names = namesOf(joined.state?.events ?? []);
    const found = pageOf({ account, names, room, self }, [
      ...hits,
      ...edited.flat(),
    ]);
    return found.filter((each) => each.deleted !== true);
  });

export const searchLive = implement(search, (input) =>
  Effect.gen(function* searching() {
    yield* fromHub("bridges");
    if (input.query === undefined || input.query.trim() === "") {
      return yield* refuse(
        "search",
        "another_route",
        "messages::list pages through a chat's history; the homeserver's search takes words only"
      );
    }
    const logins = yield* loginsByNetwork;
    // An account named must be one kept here: a found login's is refused as never given out.
    if (input.account !== undefined) {
      yield* keptAccountIn(input.account, logins);
    }
    const { user } = yield* Machine;
    const found = yield* searchRooms({
      cursor: input.cursor,
      limit: input.limit ?? 20,
      rooms: input.chat === undefined ? undefined : [input.chat],
      words: input.query,
    });
    const roomIds = [...new Set(found.results.map(({ room }) => room))];
    const rooms = roomIds.length === 0 ? {} : yield* snapshot(roomIds);
    // Found or not: a chat of a silent network, or of an account that is not connected, is said to
    // be one, never to hold nothing.
    const named =
      input.chat !== undefined &&
      logins.silent.size + logins.unconnected.size > 0
        ? (yield* onePortalWith(input.chat, logins)).account
        : input.account;
    const portals = new Map(
      roomIds.flatMap((id) => {
        const joined = rooms[id];
        const portal =
          joined === undefined ? undefined : portalOf(id, joined, logins, user);
        return portal === undefined ? [] : [[id, portal] as const];
      })
    );
    const { after, before } = input;
    const inChats = yield* Effect.forEach(
      [...portals].filter(
        ([, { account }]) =>
          input.account === undefined || account === input.account
      ),
      ([id, portal]) =>
        foundIn(
          id,
          portal,
          found.results.flatMap(({ room, result }) =>
            room === id ? [result] : []
          )
        )
    );
    const shown = inChats
      .flat()
      .filter(
        (each) =>
          sentBy(each, input.from) &&
          hasMedia(each, input.media) &&
          (after === undefined || each.sent_at > after) &&
          (before === undefined || each.sent_at < before)
      )
      .toSorted((a, b) => Date.parse(b.sent_at) - Date.parse(a.sent_at));
    yield* note({ found: shown.length });
    const answer: Building<Found> = {
      has_more: found.next !== undefined,
      messages: shown,
      ...(input.account === undefined &&
        input.chat === undefined &&
        silentNetworks(logins.silent)),
      ...unconnectedNetworks(logins.unconnected, named),
    };
    if (found.next !== undefined) {
      answer.older = found.next;
    }
    return answer;
  })
);

export const peopleLive = implement(people, (input) =>
  Effect.gen(function* searching() {
    yield* fromHub("bridges");
    // Only an account kept here: a found login's is refused as one never given out.
    const parts = yield* keptAccount(input.account);
    const bridge = yield* bridgeOf(parts.network, "people::search");
    const results = yield* searchPeople(bridge, parts.login, input.query);
    yield* note({ found: results.length, network: parts.network });
    return {
      people: results.map((each) => {
        const person: Building<Person> = {
          id: each.mxid ?? each.id,
        };
        const phone = each.identifiers
          ?.find((one) => one.startsWith("tel:"))
          ?.slice("tel:".length);
        const name = displayName(each.name, person.id, each.id);
        if (name !== undefined) {
          person.name = name;
        }
        if (phone !== undefined) {
          person.phone = phone;
        }
        return person;
      }),
    };
  })
);

export const attachmentLive = implement(attachment, (input) =>
  Effect.gen(function* fetching() {
    yield* fromHub("bridges");
    const parts = attachmentParts(input.attachment);
    if (parts === undefined) {
      return yield* new Refused({
        backend: BACKEND,
        reason: "that is not an attachment this backend gave out",
      });
    }
    const { mostAttachmentMegabytes } = yield* settings.get;
    const most = Math.min(
      input.most_bytes ?? Number.POSITIVE_INFINITY,
      mostAttachmentMegabytes * 1024 * 1024
    );
    // The file is read from the message again, so only a file a message holds is fetched.
    const found = contentOf(yield* event(parts.room, parts.eventId));
    const { url } = found;
    if (url === undefined) {
      return yield* new Refused({
        backend: BACKEND,
        reason: "that message holds no file",
        status: 404,
      });
    }
    const file = yield* download(url, most);
    const named = found.filename ?? found.body;
    const mime = found.info.mimetype ?? file.type;
    yield* note({ bytes: file.data.byteLength });
    const answer: Building<Bytes> = {
      attachment: input.attachment,
      base64: Buffer.from(file.data).toString("base64"),
      size_bytes: file.data.byteLength,
    };
    if (named !== undefined) {
      answer.file_name = named;
    }
    if (mime !== undefined) {
      answer.mime_type = mime;
    }
    return answer;
  })
);
