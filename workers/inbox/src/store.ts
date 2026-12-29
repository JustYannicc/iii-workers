// What Inbox keeps, in its own scopes of iii's state worker, on disk before a write is answered.
import { Effect, Schema } from "effect";
import type { CallFailed } from "iii-effect/contract";
import { privateState, WORKER_RENAMED } from "iii-effect/private-state";

import manifest from "../package.json" with { type: "json" };
import { InboxError, ItemSchema } from "./contracts.ts";
import type { Item } from "./contracts.ts";

const QUESTIONS = "inbox.questions";
const DELIVERY = "inbox.delivery";
const state = privateState(manifest.name, [QUESTIONS, DELIVERY]);
const failed = ({ code }: CallFailed) =>
  new InboxError({
    reason: code === WORKER_RENAMED ? "forbidden" : "unavailable",
  });
const unavailable = () => new InboxError({ reason: "unavailable" });

export const checkNamespace = state.claim.pipe(Effect.mapError(failed));

const items = state.scope(QUESTIONS, ItemSchema);
export const find = (key: string) =>
  items.get(key).pipe(Effect.mapError(unavailable));
export const questions = items.list.pipe(Effect.mapError(unavailable));
export const save = (value: Item, expected?: Item) =>
  items.swap(value.id, value, expected).pipe(Effect.mapError(unavailable));

const HeldSchema = Schema.Struct({
  functionCallId: Schema.String,
  raisedAt: Schema.Int,
  sessionId: Schema.String,
});
/** What names one request of a held call to the gate. */
export type Held = typeof HeldSchema.Type;
const NeedSchema = Schema.Struct({
  /** What the agent hangs it on, as the harness names it. */
  entries: Schema.Array(Schema.String),
  /** Since when it has been missing in the harness's list. */
  gone: Schema.optionalKey(Schema.Int),
  id: Schema.String,
  since: Schema.Int,
});
/** One thing that only the person can do. */
export type Need = typeof NeedSchema.Type;
const ReceiptSchema = Schema.Struct({
  /** When a message was handed to notify. Gone once it was taken back; older records have none. */
  at: Schema.optionalKey(Schema.Int),
  /** The held call the message is about. */
  held: Schema.optionalKey(HeldSchema),
  key: Schema.String,
  /** For a conversation's actions: what it told of, and the message that is to be tried again. */
  needs: Schema.optionalKey(
    Schema.Struct({
      refused: Schema.optionalKey(
        Schema.Struct({
          message: Schema.String,
          needs: Schema.Array(NeedSchema),
        })
      ),
      told: Schema.Array(NeedSchema),
    })
  ),
  status: Schema.Literals(["sent", "unknown", "waiting", "taken"]),
});
export type Receipt = typeof ReceiptSchema.Type;
const delivery = state.scope(DELIVERY, ReceiptSchema);
export const receipt = (key: string) =>
  delivery.get(key).pipe(Effect.mapError(unavailable));
export const receipts = delivery.list.pipe(
  Effect.map((rows) => new Map(rows.map((row) => [row.key, row]))),
  Effect.mapError(unavailable)
);
/** Writes one receipt, only if what is stored is still `was` (nothing, when left out). */
export const mark = (next: Receipt, was?: Receipt) =>
  delivery.swap(next.key, next, was).pipe(Effect.mapError(unavailable));
