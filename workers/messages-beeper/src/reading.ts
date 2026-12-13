// Reading Beeper for a look: the messages of a stretch, newest first as Beeper's search pages them,
// at most a look's page budget, and each chat's network. Ids and times only leave this module.
import { Effect, Option } from "effect";

import { BeeperChat, BeeperMessage, pageOf } from "./beeper.ts";
import { json } from "./client.ts";
import { eventIdOf } from "./followed.ts";
import type { Found, stretchOf } from "./followed.ts";

/** The most pages one look reads; a busier stretch is read in parts, oldest first. */
const MOST_PAGES = 5;

/** Each chat's network, asked of Beeper once per chat while the worker runs. */
export const networks = () => {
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
          params: { chat },
          path: `/v1/chats/{chat}`,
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

const foundOf = (each: BeeperMessage): Found => ({
  account: each.accountID,
  chat: each.chatID,
  event_id: eventIdOf(each.chatID, each.id),
  from_me: each.isSender ?? false,
  message_id: each.id,
  sent_at: each.timestamp,
});

/** Every message in the stretch, newest first, and whether the read reached its start. */
export const readStretch = (stretch: ReturnType<typeof stretchOf>) =>
  Effect.gen(function* reading() {
    const found: BeeperMessage[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MOST_PAGES; page += 1) {
      const answer: typeof Page.Type = yield* json(
        {
          method: "GET",
          path: "/v1/messages/search",
          query: {
            cursor,
            dateAfter: stretch.after,
            dateBefore: stretch.before,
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
        return { complete: true, found: found.map(foundOf) };
      }
    }
    return { complete: false, found: found.map(foundOf) };
  });
