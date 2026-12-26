// What the contracts of marked functions say beyond Atlassian's documents: the fields left out on
// purpose, the answer beside what a call replaced, and the one line of everything that refuses.
import { Schema } from "effect";
import type { JsonSchema } from "effect";
import { defineFunction } from "iii-effect/contract";

/** Why any call of those is refused, whatever the person says. */
export const ALWAYS_REFUSED =
  "it always refuses and does nothing; its description says why";

/** The one describe function of everything that refuses: nobody has anything to approve there. */
export const refusedLine = (worker: string) =>
  defineFunction({
    description:
      "Says, for the person asked about a call of a function that always refuses, that it does nothing. Changes nothing.",
    id: `${worker}::refused::describe`,
    input: Schema.Struct({ arguments: Schema.Json }),
    internal: true,
    output: Schema.Struct({
      refused: Schema.String.annotate({
        description:
          "That the call is refused whatever the person says, for a gate to tell the agent that made it.",
      }),
      summary: Schema.String,
    }),
    readOnly: true,
  });

/** What a contract says beside Atlassian's summary: the mark's note, and what becomes of what a call leaves out. */
export const leftOut = (mark: {
  readonly filled?: unknown;
  readonly note?: string;
  readonly without?: Readonly<Record<string, string>>;
}) =>
  [
    ...(mark.note === undefined ? [] : [` ${mark.note}`]),
    ...(mark.filled === undefined
      ? []
      : [" Here what the call leaves out is read first and stays as it is."]),
    ...Object.entries(mark.without ?? {}).map(
      ([field, why]) => ` Does not take ${field}: ${why}.`
    ),
  ].join("");

/** An answer beside what the call replaced. */
export const withBefore = (
  answer: JsonSchema.JsonSchema
): JsonSchema.JsonSchema => ({
  properties: {
    answer,
    before: {
      description:
        "What it replaced, to put back; null when there was nothing.",
    },
  },
  required: ["answer", "before"],
  type: "object",
});
