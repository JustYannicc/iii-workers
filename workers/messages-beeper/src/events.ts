// New messages, found by asking Beeper Desktop through connect every few seconds for what arrived
// since the last time, handed to the messages hub, which calls messages::on-message for each.
// Connect carries requests, not sockets, so edits and deletions are not seen as they happen;
// messages::list shows them.
import { Duration, Effect, Layer, Option } from "effect";
import { call, implement } from "iii-effect";
import { BackendUnavailable, deliver } from "messages/backend";
import type { BackendEvent } from "messages/backend";

import { BeeperChat, BeeperMessage, message, pageOf } from "./beeper.ts";
import { BACKEND, json, part } from "./client.ts";
import * as c from "./contracts.ts";
import { settings } from "./settings.ts";
import { note } from "./shared.ts";

type Event = typeof BackendEvent.Type;

/** How many messages are remembered, so one that comes back in the next look is not news again. */
const REMEMBERED = 5000;
/** Each look starts this far before the newest message seen, so one stamped late is not missed. */
const OVERLAP_MS = 10_000;
/** The most pages one look reads; a busier stretch is caught up on the next look. */
const MOST_PAGES = 5;

/** What was seen, by chat and message id, the oldest forgotten past `REMEMBERED`. */
export const memory = () => {
  const seen = new Set<string>();
  return {
    /** Whether the message is news; remembers it either way. */
    isNew: (key: string) => {
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      if (seen.size > REMEMBERED) {
        const oldest = seen.values().next().value;
        if (oldest !== undefined) {
          seen.delete(oldest);
        }
      }
      return true;
    },
  };
};

/** Each chat's network, asked of Beeper once per chat while the worker runs. */
const networks = () => {
  const known = new Map<string, string>();
  return (chat: string) =>
    Effect.gen(function* finding() {
      const cached = known.get(chat);
      if (cached !== undefined) {
        return cached;
      }
      const found = yield* json(
        {
          method: "GET",
          path: `/v1/chats/${part(chat)}`,
          query: { maxParticipantCount: 1 },
        },
        BeeperChat
      ).pipe(Effect.option);
      return found.pipe(
        Option.map((each) => {
          known.set(chat, each.network);
          return each.network;
        }),
        Option.getOrUndefined
      );
    });
};

const Page = pageOf(BeeperMessage);

/**
 * One look: every message since `since` (Beeper pages newest first), the news among them as
 * events oldest first, and the newest time seen.
 */
export const look = <R>(
  since: number,
  seen: ReturnType<typeof memory>,
  network: (chat: string) => Effect.Effect<string | undefined, never, R>
) =>
  Effect.gen(function* looking() {
    const found: (typeof BeeperMessage.Type)[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MOST_PAGES; page += 1) {
      const answer: typeof Page.Type = yield* json(
        {
          method: "GET",
          path: "/v1/messages/search",
          query: {
            cursor,
            dateAfter: new Date(since - OVERLAP_MS).toISOString(),
            direction: cursor === undefined ? undefined : "before",
            excludeLowPriority: false,
            includeMuted: true,
            limit: 50,
          },
        },
        Page
      );
      found.push(...answer.items);
      cursor = answer.oldestCursor ?? undefined;
      if (!answer.hasMore || cursor === undefined) {
        break;
      }
    }
    const news = found
      .filter((each) => seen.isNew(`${each.chatID}\u0000${each.id}`))
      .toSorted((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    const events: Event[] = [];
    for (const each of news) {
      const on = yield* network(each.chatID);
      const event: Event = {
        account: each.accountID,
        chat: each.chatID,
        kind: "new",
        message: message(each),
        message_id: each.id,
      };
      events.push(on === undefined ? event : { ...event, network: on });
    }
    const times = found.flatMap((each) => {
      const at = Date.parse(each.timestamp);
      return Number.isNaN(at) ? [] : [at];
    });
    return { events, newest: Math.max(since, ...times) };
  });

/**
 * The look as a function of its own, so each is one wide event: how many were new, never what
 * they said. It remembers where the last good look ended; one that fails starts there again.
 */
export const lookLive = (() => {
  const seen = memory();
  const network = networks();
  let since = Date.now();
  return implement(c.look, () =>
    Effect.gen(function* looking() {
      const found = yield* look(since, seen, network);
      if (found.events.length > 0) {
        yield* call(deliver, { backend: BACKEND, events: found.events }).pipe(
          Effect.mapError(
            (failed) =>
              new BackendUnavailable({
                backend: "messages",
                reason: `the hub did not take the new messages: ${failed.code}`,
              })
          )
        );
      }
      since = found.newest;
      yield* note({ new: found.events.length });
      return { new: found.events.length };
    })
  );
})();

/** While events are switched on, a look every `pollSeconds`; a failed one is tried at the next. */
export const events = Layer.effectDiscard(
  Effect.forkScoped(
    Effect.forever(
      Effect.gen(function* polling() {
        const { events: on, pollSeconds } = yield* settings.get;
        if (on) {
          yield* call(c.look, {}).pipe(Effect.ignore);
        }
        yield* Effect.sleep(Duration.seconds(pollSeconds));
      })
    )
  )
);
