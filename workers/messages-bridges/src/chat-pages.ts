// Paging through chats whose order moves: a new message takes its chat to the front while somebody
// pages. A cursor that counted places would skip or repeat whatever crossed the edge. So a page goes
// on below the last chat given, which no other chat's coming or going changes. Once nothing is left
// there, the homeserver says which chats changed since the first page: those come last, once each, so
// none is missed and the paging ends. One that was given before comes a second time, as it reads now.
import { Effect, Option, Order, Schema } from "effect";
import type { Chat } from "messages/backend";
import { Refused } from "messages/backend";

import { BACKEND } from "./http.ts";

/** Where a chat stands: its latest activity and, for two of the same moment, its id. */
const Place = Schema.Tuple([Schema.String, Schema.String]);

const Cursor = Schema.fromJsonString(
  Schema.Union([
    /** The last chat given, and the homeserver's token of the first page. */
    Schema.Struct({ last: Place, since: Schema.String }),
    /** What is left of the chats that changed meanwhile. */
    Schema.Struct({ rest: Schema.Array(Schema.String) }),
  ])
);
const encode = Schema.encodeSync(Cursor);
const decode = Schema.decodeUnknownOption(Cursor);

const placeOf = (chat: Chat): typeof Place.Type => [
  chat.last_activity ?? "",
  chat.id,
];
const order = Order.Tuple([Order.String, Order.String]);
const isNewer = Order.isGreaterThan(order);

/** A count of chats given, as the cursors of the version before are: paged by to its end. */
const COUNT = /^\d+$/u;

const counted = (chats: readonly Chat[], from: number, most: number) => {
  const sorted = chats.toSorted((a, b) =>
    (b.last_activity ?? "").localeCompare(a.last_activity ?? "")
  );
  const to = from + most;
  return {
    chats: sorted.slice(from, to),
    older: to < sorted.length ? String(to) : undefined,
  };
};

/** The next of `ids` that are still among the chats, and the cursor to the others. */
const nextOf = (
  sorted: readonly Chat[],
  ids: readonly string[],
  most: number
) => {
  const byId = new Map(sorted.map((each) => [each.id, each]));
  const there = ids.flatMap((id) => byId.get(id) ?? []);
  const rest = there.slice(most).map(({ id }) => id);
  return {
    chats: there.slice(0, most),
    older: rest.length === 0 ? undefined : encode({ rest }),
  };
};

/**
 * One page of `chats`, newest first, from where `cursor` says the last one ended. `token` is the
 * homeserver's of the moment `chats` were read, and `changedSince` the chats that changed after one.
 */
export const pageOfChats = <E, R>(
  chats: readonly Chat[],
  page: { readonly cursor: string | undefined; readonly most: number },
  homeserver: {
    readonly token: string;
    readonly changedSince: (
      token: string
    ) => Effect.Effect<ReadonlySet<string>, E, R>;
  }
) =>
  Effect.gen(function* paging() {
    const { cursor, most } = page;
    if (cursor !== undefined && COUNT.test(cursor)) {
      return counted(chats, Number(cursor), most);
    }
    const sorted = chats.toSorted((a, b) => order(placeOf(b), placeOf(a)));
    const from = cursor === undefined ? undefined : decode(cursor);
    if (from !== undefined && Option.isNone(from)) {
      return yield* new Refused({
        backend: BACKEND,
        reason: "that cursor is none a page of chats gave: start without it",
        status: 400,
      });
    }
    const start = from?.value;
    if (start !== undefined && "rest" in start) {
      return nextOf(sorted, start.rest, most);
    }
    const below =
      start === undefined
        ? sorted
        : sorted.filter((each) => isNewer(start.last, placeOf(each)));
    const given = below.slice(0, most);
    const last = given.at(-1);
    if (below.length > most && last !== undefined) {
      return {
        chats: given,
        older: encode({
          last: placeOf(last),
          since: start?.since ?? homeserver.token,
        }),
      };
    }
    // A list that fits on its first page had no time to change.
    if (start === undefined) {
      return { chats: given, older: undefined };
    }
    const changed = yield* homeserver.changedSince(start.since);
    const here = new Set(given.map(({ id }) => id));
    const again = sorted.filter(({ id }) => changed.has(id) && !here.has(id));
    return nextOf(
      sorted,
      [...given, ...again].map(({ id }) => id),
      most
    );
  });
