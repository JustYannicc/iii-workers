// Paging through chats whose order moves: a new message takes its chat to the front while somebody
// pages. A cursor that counted places would then skip or repeat whatever crossed the edge. So it
// names chats: the newest one the paging began with, and the last one given. A page goes on below
// that last one; once nothing is left there, the chats that got something newer meanwhile come, so
// none is missed. One that was given before its new message comes a second time, as it reads now.
import { Effect, Option, Order, Schema } from "effect";
import type { Chat } from "messages/backend";
import { Refused } from "messages/backend";

import { BACKEND } from "./http.ts";

/** Where a chat stands: its latest activity and, for two of the same moment, its id. */
const Place = Schema.Tuple([Schema.String, Schema.String]);

const Cursor = Schema.fromJsonString(
  Schema.Struct({
    /** The last chat given below `top`. */
    last: Place,
    /** The newest chat there was; on the last pages, the newest given of what came after it. */
    top: Place,
  })
);
const encode = Schema.encodeSync(Cursor);
const decode = Schema.decodeUnknownOption(Cursor);

const placeOf = (chat: Chat): typeof Place.Type => [
  chat.last_activity ?? "",
  chat.id,
];
const order = Order.Tuple([Order.String, Order.String]);
const isNewer = Order.isGreaterThan(order);

/** A count of chats given, as the cursors of the version before were. */
const COUNT = /^\d+$/u;

const startOf = (cursor: string | undefined, sorted: readonly Chat[]) => {
  const [first] = sorted;
  if (first === undefined) {
    return Effect.succeed(undefined);
  }
  if (cursor === undefined) {
    return Effect.succeed({ last: undefined, top: placeOf(first) });
  }
  if (COUNT.test(cursor)) {
    const last = sorted[Math.min(Number(cursor), sorted.length) - 1];
    return Effect.succeed({
      last: last === undefined ? undefined : placeOf(last),
      top: placeOf(first),
    });
  }
  return Option.match(decode(cursor), {
    onNone: () =>
      Effect.fail(
        new Refused({
          backend: BACKEND,
          reason: "that cursor is none a page of chats gave: start without it",
          status: 400,
        })
      ),
    onSome: Effect.succeed,
  });
};

/** One page of `chats`, newest first, from where `cursor` says the last one ended. */
export const pageOfChats = (
  chats: readonly Chat[],
  cursor: string | undefined,
  most: number
) =>
  Effect.gen(function* paging() {
    const sorted = chats.toSorted((a, b) => order(placeOf(b), placeOf(a)));
    const start = yield* startOf(cursor, sorted);
    if (start === undefined) {
      return { chats: [], older: undefined };
    }
    const { last, top } = start;
    const below = sorted.filter(
      (each) => last === undefined || isNewer(last, placeOf(each))
    );
    // Oldest first, so that what comes while these are given is still ahead.
    const since = sorted
      .filter((each) => isNewer(placeOf(each), top))
      .toReversed();
    const page = [...below, ...since].slice(0, most);
    const lastBelow = below[Math.min(most, below.length) - 1];
    const newest = page.length > below.length ? page.at(-1) : undefined;
    const end = lastBelow === undefined ? last : placeOf(lastBelow);
    return {
      chats: page,
      older:
        end === undefined || page.length === below.length + since.length
          ? undefined
          : encode({
              last: end,
              top: newest === undefined ? top : placeOf(newest),
            }),
    };
  });
