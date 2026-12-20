import { createHash } from "node:crypto";

import { Effect, Result } from "effect";
import { call, EvlogLogger, neverLanded, raise } from "iii-effect";
import { notify } from "notify/contracts";

import { raised, settled } from "./contracts.ts";
import type { Item } from "./contracts.ts";
import { mark } from "./store.ts";

export const digest = (parts: readonly string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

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
    const result = yield* call(notify, {
      title:
        item.kind === "approval"
          ? "Approval requested"
          : "Your Inbox needs you",
      body: "Open Inbox in the console to review what is waiting.",
    }).pipe(Effect.result);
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
const emit = (item: Item, event: typeof raised, seen: Seen) =>
  Effect.gen(function* publish() {
    const key = `${event.id}/${item.id}`;
    if (!seen.has(key)) {
      yield* raise(event, { id: item.id, event_id: key });
      yield* mark(key, "sent");
    }
  });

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
      const key = `notify/${digest([item.id])}`;
      yield* tell(item, key, seen.get(key));
    }
  }).pipe(
    Effect.catch(() =>
      Effect.gen(function* retryLater() {
        (yield* EvlogLogger).set({ delivery: "pending" });
      })
    )
  );
