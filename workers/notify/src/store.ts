// The state worker's private accessors flush to disk before acknowledging a durable swap.
import { Config, Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { OutboxUnavailable } from "./contracts.ts";

const DELIVERY = "notify.delivery";
export const claim = defineFunction({
  id: "state::claim-namespace",
  description: "Reserve the private scope for notifications.",
  input: Schema.Struct({
    functions_prefix: Schema.String,
    scopes: Schema.Array(Schema.String),
  }),
  output: Schema.Struct({
    claimed: Schema.Boolean,
    scopes: Schema.Array(Schema.String),
    functions: Schema.Array(Schema.String),
  }),
});

const slot = { scope: Schema.String, key: Schema.String };
export const read = defineFunction({
  id: `${manifest.name}::state::get`,
  description: "Look up one delivery.",
  input: Schema.Struct(slot),
  output: Schema.Unknown,
});
export const scan = defineFunction({
  id: `${manifest.name}::state::list`,
  description: "Read a private scope.",
  input: Schema.Struct({ scope: Schema.String }),
  output: Schema.Array(Schema.Unknown),
});
export const swap = defineFunction({
  id: `${manifest.name}::state::compare-and-set`,
  description: "Commit a transition and flush it to disk.",
  input: Schema.Struct({
    ...slot,
    durable: Schema.Boolean,
    expected: Schema.optional(Schema.Unknown),
    value: Schema.Unknown,
  }),
  output: Schema.Struct({
    swapped: Schema.Boolean,
    durable: Schema.Literal(true),
  }),
});

const unavailable = () => new OutboxUnavailable({});

// A worker name override must never inherit the original worker's already registered accessors.
export const checkNamespace = Effect.gen(function* reserve() {
  const name = yield* Config.String("III_WORKER_NAME").pipe(
    Config.withDefault(""),
    Effect.mapError(unavailable)
  );
  if (name.trim() !== "" && name.trim() !== manifest.name) {
    return yield* unavailable();
  }
  const scopes = [DELIVERY];
  const result = yield* call(claim, {
    functions_prefix: manifest.name,
    scopes,
  }).pipe(Effect.mapError(unavailable));
  if (
    !scopes.every((scope) => result.scopes.includes(scope)) ||
    ![read.id, scan.id, swap.id].every((id) => result.functions.includes(id))
  ) {
    return yield* unavailable();
  }
});
const claimed = <A>(request: Effect.Effect<A, CallFailed, IIIWorker>) =>
  request.pipe(
    Effect.catchIf(
      (failure) => failure.code === "function_not_found",
      () => checkNamespace.pipe(Effect.andThen(request))
    ),
    Effect.mapError(unavailable)
  );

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
  /** Of a notice about a chat: the harness's own id of it, and which revision this is. */
  chat: Schema.optionalKey(
    Schema.Struct({ id: Schema.String, revision: Schema.Int })
  ),
  /** When it was taken back, for one that is or may be on the device (Unix milliseconds). */
  over: Schema.optionalKey(Schema.Int),
});
export type Row = typeof rowSchema.Type;

export const lookup = (key: string) =>
  claimed(call(read, { scope: DELIVERY, key })).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.NullishOr(rowSchema))),
    Effect.mapError(unavailable)
  );
export const rows = claimed(call(scan, { scope: DELIVERY })).pipe(
  Effect.flatMap(
    Schema.decodeUnknownEffect(Schema.Array(Schema.NullOr(rowSchema)))
  ),
  Effect.map((found) => found.filter((row) => row !== null)),
  Effect.mapError(unavailable)
);
const swapRow = (key: string, value: Row | null, expected?: Row) =>
  claimed(
    call(swap, { scope: DELIVERY, key, durable: true, value, expected })
  ).pipe(Effect.map((result) => result.swapped));
export const replace = (value: Row, expected?: Row) =>
  swapRow(value.key, value, expected);
/** A private scope has no delete: a swap to `null` removes the key, from state 0.24.0 on. Before, it stays as `null`. */
export const forget = (row: Row) => swapRow(row.key, null, row);
