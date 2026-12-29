// What an agent waits for that only the person can do, such as waking a computer. A conversation has one
// such card under one id, and an agent can word it anew at any time. New words are no news, but the next
// thing to do is, also when it takes the place of the last one without a gap. So Inbox remembers what it
// told of, and tells of one conversation once an hour at most.
import { createHash } from "node:crypto";

import { Clock, Effect, Equal, Result } from "effect";
import { EvlogLogger } from "iii-effect";

import {
  chatNotice,
  isSurelyNotSent,
  NEEDS_YOU,
  orLater,
  send,
} from "./delivery.ts";
import { isPatienceOver, Patience } from "./patience.ts";
import type { NeedYouItem } from "./stock-contracts.ts";
import { mark } from "./store.ts";
import type { Need, Receipt } from "./store.ts";

/** A kind of card in the harness's list: nothing to answer or to allow. */
export const ACTION = "action";

/**
 * The least time between two messages about one conversation. A card that is gone is remembered as long,
 * since a harness that has just started leaves cards out until it has read them.
 */
const HOUR_MS = 3_600_000;

/** Longer than handing a message to notify takes. Until then its receipt is another sweep's. */
const HANDED_OVER_MS = 120_000;

const PREFIX = "action/";

/** What a conversation's messages are kept under, its sub-agents' among them. */
const keyOf = (chat: string) =>
  `${PREFIX}${createHash("sha256").update(chat).digest("hex")}`;

const needOf = ({ id, ref, since_ms: since }: NeedYouItem): Need => ({
  entries: ref.entry_ids ?? [],
  id,
  since,
});

/** What notify knows the message about it by. */
const messageOf = (key: string, { id, since }: Need) => `${key}/${id}/${since}`;

const isWithin = (entries: readonly string[], others: readonly string[]) =>
  entries.every((entry) => others.includes(entry));

/**
 * Whether `now` is what `before` was. The same words keep their time. In other words it still hangs on all
 * it hung on at first (an observer, a timer): once one of those is through, it may be the next thing, and
 * one message too many beats one that never comes.
 */
const isSame = (before: Need, now: Need) =>
  before.id === now.id &&
  (before.since === now.since ||
    (before.gone === undefined && isWithin(before.entries, now.entries)));

const isAmong = (needs: readonly Need[], need: Need) =>
  needs.some((each) => isSame(each, need));

/** What a message was about, as it stands now. `isWhole`: what is not among `current` is gone. */
const carried = (
  needs: readonly Need[],
  current: readonly Need[],
  { isWhole, now }: { readonly isWhole: boolean; readonly now: number }
) =>
  needs.flatMap((need): readonly Need[] => {
    const next = current.find(({ id }) => id === need.id);
    if (next !== undefined) {
      if (!isSame(need, next)) {
        return [];
      }
      // What came to it later may go again without making it something new.
      const isWider = isWithin(need.entries, next.entries);
      return [isWider ? { ...next, entries: need.entries } : next];
    }
    if (!isWhole) {
      return [need];
    }
    const { gone = now } = need;
    return now - gone < HOUR_MS ? [{ ...need, gone }] : [];
  });

interface Sweep {
  /** False when the chats tell of their own cards. */
  readonly isTold: boolean;
  /** False when the harness's list could not be read, or not all of it: then nothing is known to be gone. */
  readonly isWhole: boolean;
}

/** A conversation: what its messages are kept under, and its id while something waits there. */
interface Where {
  readonly chat?: string;
  readonly key: string;
}

/** Hands one message to notify, and keeps what came of it. */
const ring = (
  message: string,
  { told, untold }: Record<"told" | "untold", readonly Need[]>,
  { chat, key, previous }: Where & { readonly previous?: Receipt }
) =>
  Effect.gen(function* tellOnce() {
    const now = yield* Clock.currentTimeMillis;
    const attempt: Receipt = {
      at: now,
      key,
      needs: { told: [...told, ...untold] },
      status: "unknown",
    };
    if (!(yield* mark(attempt, previous))) {
      return;
    }
    const notice = (yield* chatNotice(chat)) ?? NEEDS_YOU;
    const result = yield* send(notice, message).pipe(Effect.result);
    if (Result.isSuccess(result)) {
      yield* mark({ ...attempt, status: "sent" }, attempt);
      return;
    }
    const isUnsent = isSurelyNotSent(result.failure);
    // notify never sends one id twice, so it may be asked again when it could not use its records.
    const isRepeated = isUnsent || result.failure._tag === "OutboxUnavailable";
    if (isRepeated) {
      // One that may have been sent all the same counts for the hour.
      const at = isUnsent ? previous?.at : now;
      const refused = { message, needs: untold };
      yield* mark(
        {
          key,
          needs: { refused, told },
          status: "waiting",
          ...(at !== undefined && { at }),
        },
        attempt
      );
    }
    (yield* EvlogLogger).set({
      notification: isRepeated ? "waiting" : "unknown",
    });
  });

/** Whether another sweep may still be handing the last message to notify. */
const isUnderWay = ({ at, status }: Receipt, now: number) =>
  status === "unknown" && at !== undefined && now - at < HANDED_OVER_MS;

/**
 * Whether a conversation has waited long enough for a message about these. It counts from the first of them,
 * whatever took its place since: an agent that words its card anew all the time would never be heard.
 */
const isChatDue = (key: string, untold: readonly Need[], isWhole: boolean) =>
  Effect.gen(function* waitedEnough() {
    const { chats } = yield* Patience;
    if (untold.length === 0) {
      // A list that could not be read says nothing about what waits.
      if (isWhole) {
        chats.delete(key);
      }
      return false;
    }
    const raisedAt = Math.min(
      chats.get(key) ?? Infinity,
      ...untold.map(({ since }) => since)
    );
    const isOver = yield* isPatienceOver({ raisedAt });
    if (isOver) {
      // It is told now. What comes after it has a wait of its own.
      chats.delete(key);
    } else {
      chats.set(key, raisedAt);
    }
    return isOver;
  });

/** A conversation nobody was told of yet. */
const tellFirst = (where: Where, current: readonly Need[], isTold: boolean) =>
  Effect.gen(function* tellOnce() {
    const [first] = current;
    if (
      isTold &&
      first !== undefined &&
      (yield* isChatDue(where.key, current, true))
    ) {
      yield* ring(
        messageOf(where.key, first),
        { told: [], untold: current },
        where
      );
    }
  });

/** One conversation with a receipt, and the actions that wait there now. */
const tellOfChat = (
  where: Where,
  current: readonly Need[],
  previous: Receipt,
  { isTold, isWhole }: Sweep
) =>
  Effect.gen(function* tellOnceAnHour() {
    const now = yield* Clock.currentTimeMillis;
    if (isUnderWay(previous, now)) {
      return;
    }
    const before = previous.needs?.told ?? [];
    const untold = current.filter((need) => !isAmong(before, need));
    const told = carried(before, current, { isWhole, now });
    // A refused message is tried again under the id it had, whatever the words are by now, and for what it
    // was about alone: notify may have sent it, and would not send it for anything else.
    const refused = carried(previous.needs?.refused?.needs ?? [], current, {
      isWhole,
      now,
    });
    const again = untold.filter((need) => isAmong(refused, need));
    const message = previous.needs?.refused?.message;
    const [first] = untold;
    if (isTold && message !== undefined && again.length > 0) {
      yield* ring(message, { told, untold: again }, { ...where, previous });
      return;
    }
    const isDue = now - (previous.at ?? -HOUR_MS) >= HOUR_MS;
    if (
      isTold &&
      isDue &&
      (yield* isChatDue(where.key, untold, isWhole)) &&
      first !== undefined
    ) {
      yield* ring(
        messageOf(where.key, first),
        { told, untold },
        { ...where, previous }
      );
      return;
    }
    const needs = {
      told,
      ...(message !== undefined &&
        refused.length > 0 && { refused: { message, needs: refused } }),
    };
    if (!Equal.equals(needs, previous.needs)) {
      yield* mark({ ...previous, needs }, previous);
    }
  });

/** Tells of what waits, by conversation, and notes what is gone. */
export const deliverActions = (
  actions: readonly NeedYouItem[],
  seen: ReadonlyMap<string, Receipt>,
  sweep: Sweep
) =>
  Effect.gen(function* deliverByChat() {
    const chats = new Map<string, { chat?: string; needs: Need[] }>();
    const waiting = new Set<string>();
    for (const key of seen.keys()) {
      if (key.startsWith(PREFIX)) {
        chats.set(key, { needs: [] });
      }
    }
    for (const action of actions) {
      const { root_session_id: chat } = action;
      const key = keyOf(chat);
      waiting.add(key);
      const needs = [...(chats.get(key)?.needs ?? []), needOf(action)];
      chats.set(key, { chat, needs });
    }
    const patience = yield* Patience;
    for (const key of patience.chats.keys()) {
      if (sweep.isWhole && !waiting.has(key)) {
        patience.chats.delete(key);
      }
    }
    for (const [key, { chat, needs }] of chats) {
      const previous = seen.get(key);
      const where = { key, ...(chat !== undefined && { chat }) };
      yield* (
        previous === undefined
          ? tellFirst(where, needs, sweep.isTold)
          : tellOfChat(where, needs, previous, sweep)
      ).pipe(orLater);
    }
  });
