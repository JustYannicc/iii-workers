// A durable swap persists its own scope. Claim the existing scopes in place so
// public journals and journals from either state release keep the same rows.
import { Effect, Schedule, Schema } from "effect";
import { call, CallFailed, defineFunction } from "iii-effect";
import type { FunctionSpec, IIIWorker } from "iii-effect";
import { stateGet, stateList, stateSwap, stateTake } from "iii-effect/state";

import type { Slot, StateJournalOptions } from "./journal.ts";

const claimNamespace = defineFunction({
  description: "Reserve a private state namespace for the calling worker.",
  id: "state::claim-namespace",
  input: Schema.Struct({
    functions_prefix: Schema.String,
    scopes: Schema.Array(Schema.String),
  }),
  output: Schema.Unknown,
});

const privateAccess = (worker: string) => ({
  get: defineFunction({
    id: `${worker}::state::get`,
    description: stateGet.description,
    input: stateGet.input,
    output: stateGet.output,
  }),
  list: defineFunction({
    id: `${worker}::state::list`,
    description: stateList.description,
    input: stateList.input,
    output: stateList.output,
  }),
  swap: defineFunction({
    id: `${worker}::state::compare-and-set`,
    description: "Compare and persist this scope, even on an unmatched retry.",
    input: Schema.Struct({
      durable: Schema.Literal(true),
      expected: Schema.optional(Schema.Unknown),
      key: Schema.String,
      scope: Schema.String,
      value: Schema.Unknown,
    }),
    output: Schema.Struct({
      current: Schema.optional(Schema.Unknown),
      durable: Schema.Literal(true),
      swapped: Schema.Boolean,
      volatile: Schema.optionalKey(Schema.Literal(false)),
    }),
  }),
});

interface Write extends Slot {
  readonly expected?: unknown;
  readonly value: unknown;
}

export const stateAccess = (options: StateJournalOptions) =>
  Effect.gen(function* access() {
    const worker = yield* Effect.context<IIIWorker>();
    const retry = Schedule.min([
      Schedule.exponential("100 millis", 2),
      Schedule.spaced("5 seconds"),
    ]).pipe(Schedule.upTo({ duration: options.retryFor }));
    const timeout = { timeout: options.timeout };
    const owned = options.flush ? privateAccess(options.worker) : undefined;
    const claimed = new Set<string>();

    // The claim itself can still be waiting for the periodic save when state dies.
    // Reclaim on a failed accessor, including when this worker stayed up throughout.
    const send = <I extends { readonly scope: string }, O>(
      spec: FunctionSpec<I, O, never>,
      input: I
    ) =>
      Effect.suspend(() => {
        let attempts = 0;
        const { scope } = input;
        return Effect.gen(function* attempt() {
          if (owned && !claimed.has(scope)) {
            yield* call(
              claimNamespace,
              {
                functions_prefix: options.worker,
                scopes: [scope],
              },
              timeout
            );
            claimed.add(scope);
          }
          // A failed claim alone cannot have written a record.
          attempts += 1;
          const answer = yield* call(spec, input, timeout).pipe(
            Effect.tapError(() => Effect.sync(() => claimed.delete(scope)))
          );
          return { answer, retried: attempts > 1 };
        }).pipe(Effect.retry(retry), Effect.provide(worker));
      });

    const get = (slot: Slot) =>
      send(owned?.get ?? stateGet, slot).pipe(
        Effect.map(({ answer }) => answer)
      );
    const write = (input: Write) =>
      owned
        ? send(owned.swap, { ...input, durable: true })
        : send(stateSwap, input);

    return {
      get,
      list: (scope: string) =>
        send(owned?.list ?? stateList, { scope }).pipe(
          // 0.23.5 keeps a deleted key as null. 0.24.2 removes it.
          Effect.map(({ answer }) => answer.filter((value) => value !== null))
        ),
      remove: (slot: Slot) =>
        Effect.gen(function* removeRecord() {
          if (!owned) {
            yield* send(stateTake, slot);
            return;
          }
          for (let round = 0; round < 16; round += 1) {
            const expected = yield* get(slot);
            const { answer, retried } = yield* write({
              ...slot,
              expected,
              value: null,
            });
            // A first miss lost a race before deletion. After a lost reply
            // the delete may have landed and the replacement is a later wake.
            if (answer.swapped || retried) {
              return;
            }
          }
          return yield* new CallFailed({
            code: "delete_conflict",
            functionId: owned.swap.id,
            message: "The journal record kept changing during deletion",
          });
        }),
      write,
    };
  });
