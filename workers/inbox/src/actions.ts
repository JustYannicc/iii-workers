// What an agent waits for that only the person can do, such as waking a computer. A conversation has one
// such card under one id, and an agent can word it anew at any time. New words are no news, but the next
// thing to do is, also when it takes the place of the last one without a gap. So Inbox remembers what it
// told of, and tells of one conversation once an hour at most.
import { createHash } from "node:crypto";

import { Clock, Effect, Equal, Result } from "effect";
import { EvlogLogger } from "iii-effect";

import { isSurelyNotSent, NEEDS_YOU, orLater, send } from "./delivery.ts";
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

/**
 * Whether `now` is what `before` was. The same words keep their time. In other words it still hangs on all
 * it hung on (an observer, a timer): once one of those is through, the agent waits for something else.
 */
const isSame = (before: Need, now: Need) =>
  before.id === now.id &&
  (before.since === now.since ||
    (before.gone === undefined &&
      before.entries.every((entry) => now.entries.includes(entry))));

const isAmong = (needs: readonly Need[], need: Need) =>
  needs.some((each) => isSame(each, need));

/** What was told of, as it stands now. `isWhole`: what is not among `current` is gone. */
const carried = (
  told: readonly Need[],
  current: readonly Need[],
  { isWhole, now }: { readonly isWhole: boolean; readonly now: number }
) =>
  told.flatMap((need): readonly Need[] => {
    const next = current.find(({ id }) => id === need.id);
    if (next !== undefined) {
      return isSame(need, next) ? [next] : [];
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

/** Hands one message to notify, and keeps what came of it. */
const ring = (
  message: string,
  { told, untold }: Record<"told" | "untold", readonly Need[]>,
  { key, previous }: { readonly key: string; readonly previous?: Receipt }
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
    const result = yield* send(NEEDS_YOU, message).pipe(Effect.result);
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

/** One conversation, with the actions that wait there now. */
const tellOfChat = (
  key: string,
  current: readonly Need[],
  previous: Receipt | undefined,
  { isTold, isWhole }: Sweep
) =>
  Effect.gen(function* tellOnceAnHour() {
    const now = yield* Clock.currentTimeMillis;
    if (previous === undefined) {
      const [first] = current;
      if (isTold && first !== undefined) {
        const needs = { told: [], untold: current };
        yield* ring(messageOf(key, first), needs, { key });
      }
      return;
    }
    if (isUnderWay(previous, now)) {
      return;
    }
    const { refused, told: before } = previous.needs ?? { told: [] };
    const untold = current.filter((need) => !isAmong(before, need));
    const told = carried(before, current, { isWhole, now });
    // The same message again, under the id it had, whatever the words are by now.
    const again = untold.some((need) => isAmong(refused?.needs ?? [], need))
      ? refused
      : undefined;
    const [first] = untold;
    const isDue =
      again !== undefined || now - (previous.at ?? -HOUR_MS) >= HOUR_MS;
    if (isTold && first !== undefined && isDue) {
      yield* ring(
        again?.message ?? messageOf(key, first),
        { told, untold },
        { key, previous }
      );
      return;
    }
    const needs = again === undefined ? { told } : { refused: again, told };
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
    const chats = new Map<string, Need[]>();
    for (const key of seen.keys()) {
      if (key.startsWith(PREFIX)) {
        chats.set(key, []);
      }
    }
    for (const action of actions) {
      const key = keyOf(action.root_session_id);
      chats.set(key, [...(chats.get(key) ?? []), needOf(action)]);
    }
    for (const [key, current] of chats) {
      yield* tellOfChat(key, current, seen.get(key), sweep).pipe(orLater);
    }
  });
