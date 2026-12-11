// Finding sources and calling them. A source is a worker named `chat-history-<source>` that serves
// `chat-history-<source>::describe`; the layer reads the engine's function list for those ids,
// the way `judge` finds `judge-<name>::evaluate`, so a new assistant needs no change here.
import { Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { sourceContracts } from "./contracts.ts";
import type { SourceDescription } from "./contracts.ts";
import { SOURCE_NAME } from "./history.ts";
import type { Source } from "./history.ts";

const functionsList = defineFunction({
  description: "Every function the engine knows (the engine's own).",
  id: "engine::functions::list",
  input: Schema.Struct({ include_internal: Schema.Boolean }),
  output: Schema.Struct({
    functions: Schema.Array(Schema.Struct({ function_id: Schema.String })),
  }),
});

const DESCRIBE = /^chat-history-(?<source>.+)::describe$/u;

/** The sources running on the engine now; none when the listing cannot be read. */
export const runningSources: Effect.Effect<
  readonly Source[],
  never,
  IIIWorker
> = call(functionsList, { include_internal: true }).pipe(
  Effect.map(({ functions }) =>
    functions.flatMap(({ function_id }) => {
      const source = DESCRIBE.exec(function_id)?.groups?.source;
      return source !== undefined && SOURCE_NAME.test(source) ? [source] : [];
    })
  ),
  Effect.orElseSucceed(() => [])
);

const known = new Map<Source, ReturnType<typeof sourceContracts>>();

/** The contracts of one source, made once. */
export const contractsOf = (source: Source) => {
  const found = known.get(source);
  if (found !== undefined) {
    return found;
  }
  const made = sourceContracts(source);
  known.set(source, made);
  return made;
};

/** What a source says of itself, or null when it does not answer. */
export const describeSource = (
  source: Source
): Effect.Effect<SourceDescription | null, never, IIIWorker> =>
  call(contractsOf(source).describe, {}).pipe(Effect.orElseSucceed(() => null));
