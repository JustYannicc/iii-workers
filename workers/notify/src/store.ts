// What Notify keeps, in its own scope of iii's state worker, on disk before a write is answered.
import { Effect, Schema } from "effect";
import { privateState } from "iii-effect/private-state";

import manifest from "../package.json" with { type: "json" };
import { OutboxUnavailable } from "./contracts.ts";

const DELIVERY = "notify.delivery";
const state = privateState(manifest.name, [DELIVERY]);
const unavailable = () => new OutboxUnavailable({});

export const checkNamespace = state.claim.pipe(Effect.mapError(unavailable));

const payloadSchema = Schema.Struct({
  title: Schema.String,
  message: Schema.String,
  priority: Schema.Int,
  click: Schema.optionalKey(Schema.String),
});
export type Payload = typeof payloadSchema.Type;

/** What a worker told the person, whole, for iii's own page. Only `title` and `body` went to a device. */
const noticeSchema = Schema.Struct({
  from: Schema.String,
  title: Schema.String,
  body: Schema.String,
  details: Schema.optionalKey(Schema.String),
  links: Schema.Array(
    Schema.Struct({ label: Schema.String, link: Schema.String })
  ),
});
export type Notice = typeof noticeSchema.Type;
const rowSchema = Schema.Struct({
  key: Schema.String,
  created: Schema.Int,
  attempts: Schema.Int,
  state: Schema.Literals([
    "pending",
    "unknown",
    "accepted",
    "expired",
    "withdrawn",
  ]),
  retry: Schema.Int,
  expires: Schema.Int,
  receipt: Schema.String,
  generation: Schema.optionalKey(Schema.String),
  payload: Schema.optionalKey(payloadSchema),
  /** Until it is over or old. Never one of Inbox's, which lists what it tells of itself. */
  notice: Schema.optionalKey(noticeSchema),
  /** A notice its sender revises. Keep the original field name for existing chat receipts. */
  chat: Schema.optionalKey(
    Schema.Struct({ id: Schema.String, revision: Schema.Int })
  ),
  /** When it was taken back, for one that is or may be on the device (Unix milliseconds). */
  over: Schema.optionalKey(Schema.Int),
});
export type Row = typeof rowSchema.Type;

const deliveries = state.scope(DELIVERY, rowSchema);
export const lookup = (key: string) =>
  deliveries.get(key).pipe(Effect.mapError(unavailable));
export const rows = deliveries.list.pipe(Effect.mapError(unavailable));
const swapRow = (key: string, value: Row | null, expected?: Row) =>
  deliveries.swap(key, value, expected).pipe(Effect.mapError(unavailable));
export const replace = (value: Row, expected?: Row) =>
  swapRow(value.key, value, expected);
/** A private scope has no delete: a swap to `null` removes the key, from state 0.24.0 on. Before, it stays as `null`. */
export const forget = (row: Row) => swapRow(row.key, null, row);
