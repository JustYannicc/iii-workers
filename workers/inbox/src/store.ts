// The state worker's private accessors flush to disk before acknowledging a durable swap.
import { Config, Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { InboxError, ItemSchema } from "./contracts.ts";
import type { Item } from "./contracts.ts";

const QUESTIONS = "inbox.questions";
const DELIVERY = "inbox.delivery";
export const claim = defineFunction({
  id: "state::claim-namespace",
  description: "Reserve the question and delivery scopes for Inbox.",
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
  description: "Look up one question or delivery.",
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

const unavailable = () => new InboxError({ reason: "unavailable" });

// A worker name override must never inherit the original worker's already registered accessors.
export const checkNamespace = Effect.gen(function* reserve() {
  const name = yield* Config.String("III_WORKER_NAME").pipe(
    Config.withDefault(""),
    Effect.mapError(unavailable)
  );
  if (name.trim() !== "" && name.trim() !== manifest.name) {
    return yield* new InboxError({ reason: "forbidden" });
  }
  const scopes = [QUESTIONS, DELIVERY];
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

export const find = (key: string) =>
  claimed(call(read, { scope: QUESTIONS, key })).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.NullishOr(ItemSchema))),
    Effect.mapError(unavailable)
  );
export const questions = claimed(call(scan, { scope: QUESTIONS })).pipe(
  Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(ItemSchema))),
  Effect.mapError(unavailable)
);

const commit = (input: typeof swap.input.Type) =>
  claimed(call(swap, input)).pipe(Effect.map((result) => result.swapped));
export const save = (value: Item, expected?: Item) =>
  commit({
    durable: true,
    scope: QUESTIONS,
    key: value.id,
    value,
    expected,
  });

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
export const receipt = (key: string) =>
  claimed(call(read, { scope: DELIVERY, key })).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.NullishOr(ReceiptSchema))),
    Effect.mapError(unavailable)
  );
export const receipts = claimed(call(scan, { scope: DELIVERY })).pipe(
  Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(ReceiptSchema))),
  Effect.map((rows) => new Map(rows.map((row) => [row.key, row]))),
  Effect.mapError(unavailable)
);
/** Writes one receipt, only if what is stored is still `was` (nothing, when left out). */
export const mark = (next: Receipt, was?: Receipt) =>
  commit({
    scope: DELIVERY,
    key: next.key,
    durable: true,
    value: next,
    expected: was,
  });
