// Full declared failures stay in this process and can be read once by the matching caller of the
// failing function. Nothing here is durable or sent to a logger.
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";

import { FailureDetailUnavailable } from "./failure-detail-contract.ts";
import {
  HARNESS_SESSION_METADATA_KEY,
  harnessSessionOf,
  recordMetadata,
} from "./failure-identifiers.ts";
import type { CallMetadata } from "./failure-identifiers.ts";
import { CurrentInvocation } from "./service.ts";
import type { Invocation } from "./service.ts";

/** Detail references expire after one minute and are consumed by the matching caller's fetch. */
export const FAILURE_DETAIL_TTL_MS = 60_000;

/** A worker holds at most this many failures at once. */
export const FAILURE_DETAIL_MAX_ENTRIES = 256;

/** A worker holds at most this many serialized bytes of detail entries at once. */
export const FAILURE_DETAIL_MAX_BYTES = 1_048_576;

/** The invocation's caller identity; only the worker name is stamped by the engine. */
export interface FailureCaller {
  readonly worker: string;
  readonly function: string;
  readonly invocation: string;
  readonly session: string | undefined;
}

interface SessionMarker {
  readonly invalid: boolean;
  readonly value: string | undefined;
}

const sessionMarker = (metadata: CallMetadata): SessionMarker => {
  const record = recordMetadata(metadata);
  if (
    record === undefined ||
    !Object.hasOwn(record, HARNESS_SESSION_METADATA_KEY)
  ) {
    return { invalid: false, value: undefined };
  }
  const value = harnessSessionOf(record);
  return value === undefined
    ? { invalid: true, value: undefined }
    : { invalid: false, value };
};

const callerOf = (
  caller: Invocation["caller"],
  metadata: CallMetadata
): FailureCaller | undefined => {
  if (
    caller === undefined ||
    caller?.worker === undefined ||
    caller.worker === "" ||
    caller.function === undefined ||
    caller.function === "" ||
    caller.invocation === undefined ||
    caller.invocation === ""
  ) {
    return undefined;
  }
  const session = sessionMarker(metadata);
  if (session.invalid) {
    return undefined;
  }
  return {
    function: caller.function,
    invocation: caller.invocation,
    session: session.value,
    worker: caller.worker,
  };
};

/** The original caller identity recorded on the failed invocation. */
export const failureCallerOf = (
  invocation: Invocation | undefined
): FailureCaller | undefined =>
  invocation === undefined
    ? undefined
    : callerOf(
        invocation.caller,
        Option.getOrUndefined(
          Schema.decodeUnknownOption(Schema.Json)(invocation.metadata)
        )
      );

const sameCaller = (left: FailureCaller, right: FailureCaller): boolean =>
  left.worker === right.worker &&
  left.function === right.function &&
  left.invocation === right.invocation &&
  left.session === right.session;

interface Entry {
  readonly bytes: number;
  readonly expiresAt: bigint;
  readonly failure: Schema.Json;
  readonly caller: FailureCaller;
}

export interface FailureDetailStore {
  readonly clear: Effect.Effect<void>;
  /** Prunes expired entries at their deadline without polling when the store is empty. */
  readonly expiration: Effect.Effect<never>;
  readonly prune: Effect.Effect<void>;
  readonly record: (
    failure: Schema.Json,
    caller: FailureCaller | undefined
  ) => Effect.Effect<string | undefined>;
  readonly take: (
    reference: string,
    caller: FailureCaller | undefined
  ) => Effect.Effect<Schema.Json | undefined>;
}

/** A fresh, memory-only detail store. Creating a new one models a worker restart. */
export const makeFailureDetailStore = (): Effect.Effect<FailureDetailStore> =>
  Effect.gen(function* makeFailureDetailStoreEffect() {
    const changed = yield* Queue.dropping<undefined>(1);
    const entries = new Map<string, Entry>();
    let bytes = 0;

    const remove = (reference: string): void => {
      const entry = entries.get(reference);
      if (entry === undefined) {
        return;
      }
      entries.delete(reference);
      bytes -= entry.bytes;
    };

    const pruneAt = (now: bigint): void => {
      for (const [reference, entry] of entries) {
        if (entry.expiresAt <= now) {
          remove(reference);
        }
      }
    };

    const recordAt = (
      failure: Schema.Json,
      caller: FailureCaller,
      now: bigint
    ): string | undefined => {
      let reference = "";
      do {
        const random = globalThis.crypto.getRandomValues(new Uint8Array(16));
        reference = Buffer.from(random).toString("hex");
      } while (entries.has(reference));
      const full = JSON.stringify({ caller, failure, reference });
      if (full === undefined) {
        return undefined;
      }
      const fullBytes = Buffer.byteLength(full);
      if (fullBytes > FAILURE_DETAIL_MAX_BYTES) {
        return undefined;
      }
      const expiresAt = now + BigInt(FAILURE_DETAIL_TTL_MS) * 1_000_000n;
      const encoded = JSON.stringify({
        caller,
        expiresAt: expiresAt.toString(),
        failure,
        reference,
      });
      if (encoded === undefined) {
        return undefined;
      }
      const entryBytes = Buffer.byteLength(encoded);
      pruneAt(now);
      if (entryBytes > FAILURE_DETAIL_MAX_BYTES) {
        return undefined;
      }
      while (true) {
        if (
          entries.size < FAILURE_DETAIL_MAX_ENTRIES &&
          bytes + entryBytes <= FAILURE_DETAIL_MAX_BYTES
        ) {
          break;
        }
        const oldest = entries.keys().next().value;
        if (oldest === undefined) {
          break;
        }
        remove(oldest);
      }
      entries.set(reference, {
        bytes: entryBytes,
        caller,
        expiresAt,
        failure,
      });
      bytes += entryBytes;
      return reference;
    };

    const takeAt = (
      reference: string,
      caller: FailureCaller | undefined,
      now: bigint
    ): Schema.Json | undefined => {
      const entry = entries.get(reference);
      if (entry === undefined) {
        return undefined;
      }
      if (entry.expiresAt <= now) {
        remove(reference);
        return undefined;
      }
      // A wrong caller learns nothing and cannot consume the rightful caller's reference.
      if (caller === undefined || !sameCaller(entry.caller, caller)) {
        return undefined;
      }
      remove(reference);
      return entry.failure;
    };

    const nextExpiry = (): bigint | undefined => {
      let next: bigint | undefined;
      for (const entry of entries.values()) {
        if (next === undefined || entry.expiresAt < next) {
          next = entry.expiresAt;
        }
      }
      return next;
    };

    const prune = Effect.gen(function* pruneExpired() {
      const now = yield* Clock.monotonicTimeNanos;
      yield* Effect.sync(() => {
        pruneAt(now);
      });
    });

    const expiration = Effect.forever(
      Effect.gen(function* waitForNextExpiry() {
        yield* prune;
        const deadline = yield* Effect.sync(nextExpiry);
        if (deadline === undefined) {
          yield* Queue.take(changed);
          return;
        }
        const remaining = deadline - (yield* Clock.monotonicTimeNanos);
        if (remaining <= 0n) {
          return;
        }
        yield* Effect.race(
          Effect.sleep(Duration.nanos(remaining)),
          Queue.take(changed).pipe(Effect.asVoid)
        );
      })
    );

    return {
      clear: Effect.sync(() => {
        entries.clear();
        bytes = 0;
      }).pipe(Effect.andThen(Queue.offer(changed, undefined)), Effect.asVoid),
      expiration,
      prune,
      record: (failure, caller) =>
        Effect.gen(function* recordFailure() {
          const now = yield* Clock.monotonicTimeNanos;
          const reference = yield* Effect.sync(() =>
            caller === undefined ? undefined : recordAt(failure, caller, now)
          );
          if (reference !== undefined) {
            yield* Queue.offer(changed, undefined);
          }
          return reference;
        }),
      take: (reference, caller) =>
        Effect.gen(function* takeFailure() {
          const now = yield* Clock.monotonicTimeNanos;
          return yield* Effect.sync(() => takeAt(reference, caller, now));
        }),
    };
  });

/** The generated route's handler; callers are verified against the SDK-stamped invocation. */
export const readFailureDetail =
  (store: FailureDetailStore) =>
  ({ reference }: { readonly reference: string }) =>
    Effect.gen(function* readDetail() {
      const invocation = yield* CurrentInvocation;
      const failure = yield* store.take(reference, failureCallerOf(invocation));
      if (failure === undefined) {
        return yield* new FailureDetailUnavailable({});
      }
      return { secret: failure };
    });
