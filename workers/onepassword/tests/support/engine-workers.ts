// `engine::workers::info` as iii 0.28 answers it over the workers given: strictly the one of that
// name in that namespace, else NOT_FOUND.
import { Effect, Schema } from "effect";
import { CallFailed } from "iii-effect";

export const WORKERS_INFO = "engine::workers::info";

export interface Connected {
  readonly id: string;
  readonly name: string;
  readonly namespace: string;
  /** Left out by a connection that reports none. */
  readonly pid?: number;
}

const asked = Schema.decodeUnknownSync(
  Schema.Struct({ name: Schema.String, namespace: Schema.String })
);

export const infoOver = (
  workers: readonly Connected[],
  payload: Parameters<typeof asked>[0]
) =>
  Effect.gen(function* answer() {
    const { name, namespace } = asked(payload);
    const worker = workers.find(
      (each) => each.name === name && each.namespace === namespace
    );
    if (worker === undefined) {
      return yield* new CallFailed({
        code: "NOT_FOUND",
        functionId: WORKERS_INFO,
        message: `Worker '${name}' is not connected.`,
      });
    }
    return { functions: [], observers: [], worker };
  });
