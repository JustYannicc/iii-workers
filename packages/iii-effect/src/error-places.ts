// No worker entry in a page: omit every path and mask even the contract's own words.
import type * as Schema from "effect/Schema";
import type { StandardSchemaV1 } from "effect/StandardSchema";

import type { FunctionSpec, WireSchema } from "./contract.ts";

interface Places {
  readonly answer: <O>(
    schema: WireSchema<O> | undefined,
    issue: Schema.SchemaError,
    value: O
  ) => string;
  readonly input: <I>(
    spec: Pick<FunctionSpec<I, unknown, unknown>, "input" | "inputNames">,
    value: I
  ) =>
    | {
        readonly names: ReadonlySet<string>;
        readonly at: (path: StandardSchemaV1.Issue["path"]) => string;
      }
    | undefined;
}

let registered: Places | undefined;
export const places = () => registered;

/** Only the worker imports the schema reader that supplies these. */
export const usePlaces = (reader: Places) => {
  registered = reader;
};
