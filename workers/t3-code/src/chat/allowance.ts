// How many of T3's questions become cards. iii's harness keeps every card until its chat is deleted
// and reads all of them at once, so too many would stop it for every chat.
import { Clock, Effect, Semaphore } from "effect";
import { sayOnChange } from "iii-effect";

import { MOST_CARDS } from "../limits.ts";
import type { Work } from "./chat.ts";
import { keepCards, keptCards } from "./record.ts";

const DAY = 86_400_000;
/** What the harness keeps beside a card's own words: its state, its times and an answer. */
const BESIDE = 2000;

const oneAtATime = Semaphore.makeUnsafe(1);

/** Whether this chat may have one more card, of `size` bytes; it is counted then. */
export const mayOpen = (sessionId: string, size: number): Work<boolean> =>
  oneAtATime.withPermits(1)(
    Effect.gen(function* counting() {
      if (size > MOST_CARDS.size) {
        return false;
      }
      const now = yield* Clock.currentTimeMillis;
      const { bytes, opened } = yield* keptCards;
      const today = opened.filter((at) => now - at < DAY);
      let kept = size + BESIDE;
      for (const one of Object.values(bytes)) {
        kept += one;
      }
      const isFull = kept > MOST_CARDS.kept;
      yield* sayOnChange(
        "showing the questions of T3 Code as cards",
        isFull
          ? "iii keeps too many of them; deleting old chats of T3 Code makes room"
          : undefined
      );
      if (isFull || today.length >= MOST_CARDS.aDay) {
        return false;
      }
      yield* keepCards({
        bytes: {
          ...bytes,
          [sessionId]: (bytes[sessionId] ?? 0) + size + BESIDE,
        },
        opened: [...today, now],
      });
      return true;
    })
  );

/** iii did not take the card: it does not count. */
export const notOpened = (sessionId: string, size: number): Work<void> =>
  oneAtATime.withPermits(1)(
    Effect.gen(function* undoing() {
      const { bytes, opened } = yield* keptCards;
      const left = Math.max(0, (bytes[sessionId] ?? 0) - size - BESIDE);
      yield* keepCards({
        bytes: { ...bytes, [sessionId]: left },
        opened: opened.slice(0, -1),
      });
    })
  );

/** The chat is deleted, and its cards with it. */
export const cardsGone = (sessionId: string): Work<void> =>
  oneAtATime.withPermits(1)(
    Effect.gen(function* forgetting() {
      const { bytes, opened } = yield* keptCards;
      if (bytes[sessionId] !== undefined) {
        const { [sessionId]: _gone, ...left } = bytes;
        yield* keepCards({ bytes: left, opened });
      }
    })
  );
