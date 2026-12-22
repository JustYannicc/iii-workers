import { createHash } from "node:crypto";

import { Effect, Option, Result } from "effect";
import { call, EvlogLogger, neverLanded, raise } from "iii-effect";
import { withLock } from "iii-effect-adapters/lock";
import { notify } from "notify/contracts";

import { raised, settled } from "./contracts.ts";
import type { Item } from "./contracts.ts";
import { heldId, linkTo, PageOrigin } from "./decide/place.ts";
import { mark, receipt } from "./store.ts";

export const digest = (parts: readonly string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

// The message says that something waits, never what. Its link opens the page where a held call is
// decided, when this installation has one.
export const noticeOf = (item: Item) =>
  Effect.gen(function* writeNotice() {
    const origin = yield* PageOrigin;
    const { functionCallId, kind, sessionId } = item;
    if (kind !== "approval") {
      return {
        body: "Open Inbox in the console to review what is waiting.",
        title: "Your Inbox needs you",
      };
    }
    return Option.isNone(origin) ||
      functionCallId === undefined ||
      sessionId === undefined
      ? {
          body: "Open Inbox in the console to review what is waiting.",
          title: "Approval requested",
        }
      : {
          body: "Open the link to see it and allow or deny it.",
          link: linkTo(origin.value, heldId(sessionId, functionCallId)),
          title: "An agent asks for your approval",
        };
  });

// Record the attempt before handing it to notify. A timeout or interruption may mean
// delivery, so only a definite refusal before sending makes it eligible again.
const tell = (item: Item, key: string, previous: string | undefined) =>
  Effect.gen(function* tellOnce() {
    if (previous !== undefined && previous !== "waiting") {
      return;
    }
    if (!(yield* mark(key, "unknown", previous))) {
      return;
    }
    const result = yield* call(notify, yield* noticeOf(item)).pipe(
      Effect.result
    );
    if (Result.isSuccess(result)) {
      yield* mark(key, "sent", "unknown");
      return;
    }
    const retry =
      result.failure._tag === "NowhereToTell" || neverLanded(result.failure);
    if (retry) {
      yield* mark(key, "waiting", "unknown");
    }
    (yield* EvlogLogger).set({ notification: retry ? "waiting" : "unknown" });
  });

type Seen = ReadonlyMap<string, string>;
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
    yield* mark(key, "sent");
  }).pipe(
    withLock(key, {
      scope: "inbox.publications",
      lease: "2 minutes",
      timeout: "0 millis",
    })
  );
};

/**
 * One message per question. An approval's id names the call, and a call that was allowed can come
 * back under it with another request, such as a folder: when it was asked tells them apart.
 */
export const noticeKey = ({ id, kind, raisedAt }: Item) =>
  `notify/${digest(kind === "approval" ? [id, String(raisedAt)] : [id])}`;

export const deliver = (item: Item, seen: Seen) =>
  Effect.gen(function* deliverItem() {
    if (item.kind === "question") {
      yield* emit(item, raised, seen);
      if (item.status !== "open") {
        yield* emit(item, settled, seen);
        return;
      }
    }
    if (item.status === "open") {
      const key = noticeKey(item);
      yield* tell(item, key, seen.get(key));
    }
  }).pipe(
    Effect.catch(() =>
      Effect.gen(function* retryLater() {
        (yield* EvlogLogger).set({ delivery: "pending" });
      })
    )
  );
