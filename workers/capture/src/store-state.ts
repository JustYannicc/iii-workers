// The capture index in iii's state worker (0.23.5): a private namespace claimed by this worker,
// so no other worker reads or overwrites it through the public `state::*` functions, and every
// write goes through the private compare-and-set with `durable: true`, which saves the scope to
// disk before it answers. Only small refs live here; text and audio are objects in storage.
import { isDeepStrictEqual } from "node:util";

import { Duration, Effect, Option, Schema } from "effect";
import { call, defineFunction, isObserved, raise } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import { transcriptionMoved } from "./contracts.ts";
import { StoredCapture } from "./store-record.ts";
import type { CaptureRecord } from "./store-record.ts";

/** The claiming worker's name: `functions_prefix` must equal it, and the accessors carry it. */
export const WORKER = "capture";
/** The one claimed scope: a key per capture id. */
export const SCOPE = "capture.items";

const TIMEOUT = Duration.seconds(15);

export const claimNamespace = defineFunction({
  description: "Reserve a private state namespace for the calling worker.",
  id: "state::claim-namespace",
  input: Schema.Struct({
    functions_prefix: Schema.String,
    scopes: Schema.Array(Schema.String),
  }),
  output: Schema.Struct({ claimed: Schema.optional(Schema.Boolean) }),
});

const Slot = Schema.Struct({ key: Schema.String, scope: Schema.String });

export const privateGet = defineFunction({
  description: "Read a key in the worker's private state namespace.",
  id: `${WORKER}::state::get`,
  input: Slot,
  output: Schema.NullishOr(StoredCapture),
});

export const privateList = defineFunction({
  description:
    "Every value in a scope of the worker's private state namespace.",
  id: `${WORKER}::state::list`,
  input: Schema.Struct({ scope: Schema.String }),
  output: Schema.Array(StoredCapture),
});

export const privateSwap = defineFunction({
  description:
    "Compare-and-set in the worker's private state namespace; `durable` saves before answering.",
  id: `${WORKER}::state::compare-and-set`,
  input: Schema.Struct({
    durable: Schema.Boolean,
    expected: Schema.optionalKey(StoredCapture),
    key: Schema.String,
    scope: Schema.String,
    value: StoredCapture,
  }),
  output: Schema.Struct({
    current: Schema.optional(Schema.NullishOr(StoredCapture)),
    durable: Schema.optional(Schema.Boolean),
    swapped: Schema.Boolean,
  }),
});

// The private accessors exist once the namespace is claimed: the state worker registers them on
// the first claim and again at every boot. Until then a call finds no function, so the claim is
// made then (it is idempotent: `claimed: false` when already owned) and the call sent again.
const claimed = <A>(
  send: Effect.Effect<A, CallFailed, IIIWorker>
): Effect.Effect<A, CallFailed, IIIWorker> =>
  send.pipe(
    Effect.catchIf(
      (failed) => failed.code === "function_not_found",
      () =>
        call(
          claimNamespace,
          { functions_prefix: WORKER, scopes: [SCOPE] },
          { timeout: TIMEOUT }
        ).pipe(Effect.andThen(send))
    )
  );

/** The record kept under `key`, if any (a stored null reads as none). */
export const getRef = (key: string) =>
  claimed(call(privateGet, { key, scope: SCOPE }, { timeout: TIMEOUT })).pipe(
    Effect.map(Option.fromNullishOr)
  );

/** Every record in the scope. */
export const listRefs = claimed(
  call(privateList, { scope: SCOPE }, { timeout: TIMEOUT })
);

/**
 * Write `record` at `key` only when the key is empty, saved to disk before the answer. Answers
 * whether this write won, and otherwise the record that did.
 */
export const createRef = (
  key: string,
  record: CaptureRecord
): Effect.Effect<
  | { readonly swapped: true }
  | { readonly swapped: false; readonly current: Option.Option<CaptureRecord> },
  CallFailed,
  IIIWorker
> =>
  Effect.gen(function* createOnce() {
    // No `expected`: the state worker writes only when the key is absent.
    const answer = yield* claimed(
      call(
        privateSwap,
        { durable: true, key, scope: SCOPE, value: record },
        { timeout: TIMEOUT }
      )
    );
    if (answer.swapped) {
      return { swapped: true } as const;
    }
    // An older state worker leaves `current` out of a failed swap: read it.
    const told = Option.fromNullishOr(answer.current);
    const current = Option.isSome(told) ? told : yield* getRef(key);
    return { current, swapped: false } as const;
  });

/** What a reader sees of a transcription: a renewed lease or another try changes neither. */
const progressOf = ({ transcript, transcription }: CaptureRecord) => ({
  status: transcription?.status,
  transcript: transcript?.key,
});

/** Tell who watches `id`, the console page among them. A lost event costs no write. */
const tellMoved = (id: string) =>
  Effect.gen(function* tellTranscriptionMoved() {
    if (yield* isObserved(transcriptionMoved)) {
      yield* raise(transcriptionMoved, { id }, { timeout: "2 seconds" }).pipe(
        Effect.catch(() =>
          Effect.logWarning("The transcription event was not confirmed.")
        )
      );
    }
  });

/** Only enrich the version we read. A later transcript invalidates an in-flight title. */
export const enrich = (expected: CaptureRecord, value: CaptureRecord) => {
  // Once a capture is saved, every change of its transcription is written here.
  const tell = isDeepStrictEqual(progressOf(expected), progressOf(value))
    ? Effect.void
    : tellMoved(expected.id);
  return claimed(
    call(
      privateSwap,
      {
        durable: true,
        expected,
        key: expected.id,
        scope: SCOPE,
        value,
      },
      { timeout: TIMEOUT }
    )
  ).pipe(
    Effect.map((answer) => answer.swapped),
    Effect.tap((swapped) => (swapped ? tell : Effect.void)),
    // A write without an answer may have landed.
    Effect.tapError(() => tell)
  );
};

/** The fields of a record that belong to its title. */
const titleOf = (record: CaptureRecord) =>
  Object.fromEntries(
    Object.entries(record).filter(([name]) => name.startsWith("title"))
  );

/** What a title was made from, and its own state: the same after progress, marks or clean-up. */
const titledBy = (record: CaptureRecord) => ({
  heard: record.heard ?? record.transcript,
  sample: record.sample,
  text: record.text,
  title: titleOf(record),
});

const withoutTitle = (record: CaptureRecord) =>
  Schema.decodeUnknownSync(StoredCapture)(
    Object.fromEntries(
      Object.entries(record).filter(
        ([name]) => name === "titleEnabledAtSave" || !name.startsWith("title")
      )
    )
  );

// A new transcript or another title lease invalidates a title. Transcription progress, marks and
// clean-up of the same words don't.
export const updateTitle = (reserved: CaptureRecord, value: CaptureRecord) =>
  Effect.gen(function* publishTitle() {
    if (yield* enrich(reserved, value)) {
      return true;
    }
    for (let retry = 0; retry < 3; retry += 1) {
      const found = yield* getRef(reserved.id);
      if (
        Option.isNone(found) ||
        !isDeepStrictEqual(titledBy(found.value), titledBy(reserved))
      ) {
        return false;
      }
      const next = { ...withoutTitle(found.value), ...titleOf(value) };
      if (yield* enrich(found.value, next)) {
        return true;
      }
    }
    return false;
  });
