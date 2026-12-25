// Takes a message back once what it was about is over, so that the phone does not keep asking. Best
// effort: nothing waits for it, and a message that stays leads to a page that says nothing waits.
import { Clock, Effect, Option } from "effect";
import { call, EvlogLogger, saidOnce } from "iii-effect";
import { withdraw } from "notify/contracts";
import { inboxDeliveryIds } from "notify/inbox-ids";

import type { Item } from "./contracts.ts";
import { noticeKey } from "./delivery.ts";
import { isGone } from "./stock-lookup.ts";
import { mark } from "./store.ts";
import type { Receipt } from "./store.ts";

/**
 * Whether what a message was about is over for certain. For a held call only the gate says so: the
 * harness's list can be empty for a moment, after a restart for example, while the call still waits.
 */
const isOver = ({ held, key }: Receipt, closed: ReadonlySet<string>) =>
  held === undefined
    ? Effect.succeed(closed.has(key))
    : isGone(held).pipe(
        saidOnce("inbox asking the gate about a call it told of", {
          say: "kind",
        }),
        Effect.map(Option.getOrElse(() => false))
      );

/** Longer than one hand-over to notify lasts, with its second try without the link. */
const HANDED_OVER_MS = 120_000;

/** No more is started after this long, so that a slow service holds up no sweep. */
const SWEEP_MS = 30_000;

/**
 * Whether a message may be on the phone. Without a time there is none to take back: never sent, taken
 * back already, or an older record. One that may still be on its way waits for a later sweep.
 */
const mayStand = ({ at, status }: Receipt, now: number) =>
  at !== undefined && (status === "sent" || now - at >= HANDED_OVER_MS);

/** Each message is taken back once, under every id it may have gone out with. */
const takeBack = (receipt: Receipt) =>
  Effect.gen(function* takeBackOnce() {
    const { key, status } = receipt;
    if (!(yield* mark({ key, status }, receipt))) {
      return;
    }
    for (const deliveryId of inboxDeliveryIds(key)) {
      yield* call(withdraw, { deliveryId }, { timeout: "10 seconds" }).pipe(
        saidOnce("inbox taking back a message", { say: "kind" })
      );
    }
  });

/** Takes back the messages, reminders among them, about calls and questions that no longer wait. */
export const withdrawSettled = (
  questions: readonly Item[],
  seen: ReadonlyMap<string, Receipt>
) =>
  Effect.gen(function* withdrawMessages() {
    const closed = new Set(
      questions.flatMap((item) =>
        item.status === "open" ? [] : [noticeKey(item)]
      )
    );
    const now = yield* Clock.currentTimeMillis;
    let takenBack = 0;
    const standing = [...seen.values()].filter(
      (each) =>
        mayStand(each, now) &&
        // Nothing ever says that a message about an agent's own question is over.
        (each.held !== undefined || closed.has(each.key))
    );
    // Each minute starts one further on, so that a slow service keeps none from its turn for ever.
    const first = Math.floor(now / 60_000) % Math.max(1, standing.length);
    for (const receipt of [
      ...standing.slice(first),
      ...standing.slice(0, first),
    ]) {
      if ((yield* Clock.currentTimeMillis) - now >= SWEEP_MS) {
        break;
      }
      if (yield* isOver(receipt, closed)) {
        yield* takeBack(receipt);
        takenBack += 1;
      }
    }
    (yield* EvlogLogger).set({ messages: { takenBack } });
  });
