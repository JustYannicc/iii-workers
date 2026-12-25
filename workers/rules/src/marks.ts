// Which functions only read, by their own contract: what iii-effect registers on the engine as
// `read_only` metadata (`readOnly: true`). A function that does not say so counts as a write.
import { Cache, Context, Duration, Effect, Exit, Layer, Schema } from "effect";
import { call, defineFunction } from "iii-effect";

/** What the engine says of one function: only its metadata matters here. */
export const functionInfo = defineFunction({
  description: "One function as the engine lists it.",
  id: "engine::functions::info",
  input: Schema.Struct({
    function_id: Schema.String,
    namespace: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    metadata: Schema.optional(
      Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))
    ),
  }),
});

/** Which functions the engine lists as only reading, looked up once per function a while. */
export class ReadOnlyMarks extends Context.Service<
  ReadOnlyMarks,
  {
    /** Whether `function_id` in `namespace` is read-only; a lookup that fails says not. */
    readonly of: (
      function_id: string,
      namespace: string | undefined
    ) => Effect.Effect<{
      readonly readOnly: boolean;
      readonly failed?: string;
    }>;
  }
>()("rules/ReadOnlyMarks") {}

// A function's contract changes only when its worker restarts with new code. Ten seconds keeps a
// stale or a forged mark short; a failed lookup is not kept at all.
const FRESH = "10 seconds";
// Between a namespace and a function id in a cache key; neither holds it.
const SEPARATOR = "\u0001";

export const readOnlyMarks = Layer.effect(
  ReadOnlyMarks,
  Effect.gen(function* buildMarks() {
    const cache = yield* Cache.makeWith(
      (key: string) => {
        const [namespace = "", function_id = ""] = key.split(SEPARATOR);
        return call(
          functionInfo,
          namespace === "" ? { function_id } : { function_id, namespace },
          { timeout: "1 second" }
        ).pipe(Effect.map(({ metadata }) => metadata?.read_only === true));
      },
      {
        capacity: 1024,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? FRESH : Duration.zero),
      }
    );
    return {
      of: (function_id, namespace) =>
        Cache.get(cache, `${namespace ?? ""}${SEPARATOR}${function_id}`).pipe(
          Effect.match({
            onFailure: (error) => ({ failed: error.code, readOnly: false }),
            onSuccess: (readOnly) => ({ readOnly }),
          })
        ),
    };
  })
);
