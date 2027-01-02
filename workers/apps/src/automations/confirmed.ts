// A checksum over what an automation does: its steps, what starts it and the ids of the accounts
// it reads, as the person confirmed them.
// A run reads mail only while the saved automation and its own copy of the steps both still have it.
import { createHash } from "node:crypto";

import { Schema } from "effect";

import { DefinitionSchema } from "./definition.ts";
import type { Definition } from "./definition.ts";
import { isList, isObject } from "./values.ts";

/** One text for one value, whatever order a store gives its fields back in. */
export const canonical = (value: Schema.Json): string => {
  if (isList(value)) {
    return `[${value.map((item) => canonical(item)).join(",")}]`;
  }
  if (isObject(value)) {
    const fields = Object.entries(value)
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, field]) => `${JSON.stringify(name)}:${canonical(field)}`);
    return `{${fields.join(",")}}`;
  }
  return JSON.stringify(value);
};

const written = Schema.encodeSync(
  Schema.toCodecJson(
    Schema.Struct({
      accounts: Schema.Record(Schema.String, Schema.String),
      steps: DefinitionSchema.fields.steps,
      trigger: DefinitionSchema.fields.trigger,
    })
  )
);

export const sumOf = ({
  accounts = {},
  steps,
  trigger,
}: Pick<Definition, "steps" | "trigger"> & {
  readonly accounts?: Readonly<Record<string, string>>;
}): string =>
  createHash("sha256")
    .update(canonical(written({ accounts, steps, trigger })))
    .digest("hex");
