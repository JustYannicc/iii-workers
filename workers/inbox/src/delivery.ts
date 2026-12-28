import { Clock, Effect, Option, Result } from "effect";
import { call, EvlogLogger, neverLanded, raise } from "iii-effect";
import { withLock } from "iii-effect-adapters/lock";
import { delivery, notify } from "notify/contracts";
import {
  inboxDeliveryIds,
  inboxNoticeKey,
  inboxReminderKey,
} from "notify/inbox-ids";

import { raised, settled } from "./contracts.ts";
import type { Item } from "./contracts.ts";
import { remember } from "./decide/links.ts";
import { heldId, linkTo, OpenPage } from "./decide/place.ts";
import { settings } from "./settings.ts";
import { stillHeld } from "./stock-lookup.ts";
import { mark, receipt } from "./store.ts";
import type { Held, Receipt } from "./store.ts";

// The message says that something waits, never what. Its link opens the page where a held call is
// decided, when this installation has one.
interface Notice {
  readonly body: string;
  readonly link?: string;
  readonly title: string;
}
const WITHOUT_LINK: Notice = {
  body: "Open Inbox in the console to review what is waiting.",
  title: "Approval requested",
};
/** What waits is no held call: a question, or another card. */
export const NEEDS_YOU: Notice = {
  body: "Open Inbox in the console to review what is waiting.",
  title: "Your Inbox needs you",
};
export const noticeOf = (item: Item) =>
  Effect.gen(function* writeNotice() {
    const open = yield* OpenPage;
    const { functionCallId, kind, sessionId } = item;
    if (kind === "external" && functionCallId !== undefined) {
      // A held call the gate cannot be read about: said as what it is, for the console.
      return WITHOUT_LINK;
    }
    if (kind !== "approval") {
      return NEEDS_YOU;
    }
    if (
      Option.isNone(open) ||
      functionCallId === undefined ||
      sessionId === undefined
    ) {
      return WITHOUT_LINK;
    }
    const { folder, origin } = open.value;
    yield* remember(folder, [
      { function_call_id: functionCallId, session_id: sessionId },
    ]);
    return {
      body: "Open the link to see it and allow or deny it.",
      link: linkTo(origin, heldId(sessionId, functionCallId)),
      title: "An agent asks for your approval",
    };
  });

/** The one repeat for an approval. It carries no link, and says that it is a repeat. */
export const REMINDER: Notice = {
  body: "This is a repeat. Open Inbox in the console to review what is waiting.",
  title: "Reminder: approval requested",
};

/** What notify and messages fail with when nothing was sent for certain. */
const NOTHING_SENT = new Set(["DeliveryPending", "NowhereToTell", "TooFast"]);

/**
 * Hands one notice to notify, under an id that stays the same however often this is repeated. A
 * link notify does not pass on would be refused every time, so the person is told without it.
 */
export const send = (notice: Notice, key: string) => {
  const [deliveryId, withoutLink] = inboxDeliveryIds(key);
  return call(notify, { ...notice, deliveryId }).pipe(
    Effect.catchTag("NotificationLinkRefused", () =>
      call(notify, { ...WITHOUT_LINK, deliveryId: withoutLink })
    )
  );
};

export const isSurelyNotSent = (
  failure: Effect.Error<ReturnType<typeof send>>
) => NOTHING_SENT.has(failure._tag) || neverLanded(failure, notify);

// Record the attempt before handing it to notify. A timeout or interruption may mean
// delivery, so only a definite refusal before sending makes it eligible again: at the next
// reconcile, once a minute, while the item is open.
const tell = (
  notice: Notice,
  { held, key }: { readonly held: Held | undefined; readonly key: string },
  previous: Receipt | undefined
) =>
  Effect.gen(function* tellOnce() {
    if (previous !== undefined && previous.status !== "waiting") {
      return;
    }
    const at = yield* Clock.currentTimeMillis;
    const named = held === undefined ? { at, key } : { at, held, key };
    const attempt: Receipt = { ...named, status: "unknown" };
    if (!(yield* mark(attempt, previous))) {
      return;
    }
    const result = yield* send(notice, key).pipe(Effect.result);
    if (Result.isSuccess(result)) {
      yield* mark({ ...attempt, status: "sent" }, attempt);
      return;
    }
    // notify may have sent it when it can't read or write its records. It never sends one id twice, but
    // a held call's first message has more than one: that one waits for its reminder, which has one.
    const retry =
      isSurelyNotSent(result.failure) ||
      (result.failure._tag === "OutboxUnavailable" &&
        (held === undefined || notice === REMINDER));
    if (retry) {
      // It names its call, so that the next try is known as one, wherever the call is read then.
      yield* mark(
        {
          key,
          status: "waiting",
          ...(held !== undefined && { held }),
        },
        attempt
      );
    }
    (yield* EvlogLogger).set({ notification: retry ? "waiting" : "unknown" });
  });

type Seen = ReadonlyMap<string, Receipt>;
// A sweep and the original writer may have the same stale receipt snapshot.
// Check again inside the lease. A crash after raise can still repeat this event id.
const emit = (item: Item, event: typeof raised, seen: Seen) => {
  const key = `${event.id}/${item.id}`;
  if (seen.has(key)) {
    return Effect.void;
  }
  return Effect.gen(function* publish() {
    if ((yield* receipt(key))?.status === "sent") {
      return;
    }
    yield* raise(
      event,
      { id: item.id, event_id: key },
      { timeout: "10 seconds" }
    );
    yield* mark({ key, status: "sent" });
  }).pipe(
    withLock(key, {
      scope: "inbox.publications",
      lease: "2 minutes",
      timeout: "0 millis",
    })
  );
};

/** The held call an item is about, readable or not; undefined for a question. */
const heldOf = ({
  functionCallId,
  raisedAt,
  sessionId,
}: Item): Held | undefined =>
  functionCallId === undefined || sessionId === undefined
    ? undefined
    : { functionCallId, raisedAt, sessionId };

const aboutOf = ({ functionCallId, kind }: Item) => {
  if (kind === "approval") {
    return "call";
  }
  return kind === "external" && functionCallId !== undefined
    ? "unread-call"
    : "other";
};

/** One message per question, and per request of a held call, also while the gate cannot be read. */
export const noticeKey = (item: Item) =>
  inboxNoticeKey({
    about: aboutOf(item),
    askedAt: item.raisedAt,
    id: item.id,
  });

/**
 * Whether a held call the gate cannot be read about was told of before, while it could be. The harness
 * gives it the gate's own time, so both forms name the same request. A message that was refused does
 * not count: the person still knows nothing. Read right before, since another sweep may have told it
 * while this one waited for the gate.
 */
const wasToldReadable = (item: Item) =>
  item.kind === "external" && item.functionCallId !== undefined
    ? receipt(noticeKey({ ...item, kind: "approval" })).pipe(
        Effect.map(
          (told) => told?.status === "sent" || told?.status === "unknown"
        )
      )
    : Effect.succeed(false);

/**
 * Whether the first message may never have reached the person: Inbox could not confirm it, or
 * notify says that a restart after it was accepted may have lost it.
 */
const maybeMissed = ({ key, status }: Receipt) =>
  Effect.gen(function* checkFirst() {
    if (status !== "sent") {
      return status === "unknown";
    }
    for (const deliveryId of inboxDeliveryIds(key)) {
      const answer = yield* call(
        delivery,
        { deliveryId },
        { timeout: "10 seconds" }
      );
      if (answer.status === "possibly_lost") {
        return true;
      }
    }
    return false;
  });

/**
 * One reminder for a held call whose message may never have arrived, under an id of its own: the
 * first message is never sent again. The sweep read the call and its receipt a while ago, so both
 * are read again right before. If any of it cannot be read, or the stored settings have not been
 * yet, the next sweep tries.
 */
const remind = (item: Item, firstKey: string, seen: Seen) =>
  Effect.gen(function* remindOnce() {
    const key = inboxReminderKey(firstKey);
    const previous = seen.get(key);
    if (previous !== undefined && previous.status !== "waiting") {
      return;
    }
    const first = yield* receipt(firstKey);
    if (!first || !(yield* settings.loaded)) {
      return;
    }
    const { reminderMinutes } = yield* settings.get;
    const due = (first.at ?? item.raisedAt) + reminderMinutes * 60_000;
    if ((yield* Clock.currentTimeMillis) < due) {
      return;
    }
    const held = heldOf(item);
    if (
      held === undefined ||
      !(yield* maybeMissed(first)) ||
      !(yield* stillHeld(held))
    ) {
      return;
    }
    yield* tell(REMINDER, { held, key }, previous);
  });

/**
 * Whether a message is due for this item now. Only questions can be turned off: an item Inbox
 * could not read the details of ("external") may be a held call. Until the stored choice has been
 * read, a question waits for the next reconcile, or a restart would tell every open one.
 */
const isTold = ({ kind }: Item) =>
  kind === "question" || kind === "agent"
    ? Effect.gen(function* chosen() {
        return (
          (yield* settings.loaded) && (yield* settings.get).questionMessages
        );
      })
    : Effect.succeed(true);

/** What could not be told or noted now is tried again at the next sweep. */
export const orLater = <A, E, R>(told: Effect.Effect<A, E, R>) =>
  told.pipe(
    Effect.catch(() =>
      Effect.gen(function* retryLater() {
        (yield* EvlogLogger).set({ delivery: "pending" });
      })
    )
  );

/** `key` is what the item goes by when it was told of before under another id. */
export const deliver = (item: Item, seen: Seen, key = noticeKey(item)) =>
  Effect.gen(function* deliverItem() {
    if (item.kind === "question") {
      yield* emit(item, raised, seen);
      if (item.status !== "open") {
        yield* emit(item, settled, seen);
        return;
      }
    }
    if (item.status === "open" && (yield* isTold(item))) {
      const previous = seen.get(key);
      if (yield* wasToldReadable(item)) {
        return;
      }
      if (
        item.kind === "approval" &&
        (previous?.status === "unknown" || previous?.status === "sent")
      ) {
        yield* remind(item, key, seen);
        return;
      }
      yield* tell(yield* noticeOf(item), { held: heldOf(item), key }, previous);
    }
  }).pipe(orLater);
