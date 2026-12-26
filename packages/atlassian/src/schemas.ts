// The contracts' schemas, out of the JSON Schemas Atlassian documents: every input with `account`
// and `site`, every answer read leniently, and one that is otherwise all the same passed on as it came.
import type { Withheld } from "connect/contracts";
import { BLANKED } from "connect/service-contract";
import type { JsonSchema } from "effect";
import { Schema, SchemaRepresentation } from "effect";
import { isObject } from "effect/Predicate";

import type { InputSchema, Operation, OperationTable } from "./api.ts";
import type { Given } from "./given.ts";
import { begunSchema } from "./tasks.ts";
import { answersOf } from "./withheld.ts";

/** An operation with its documented answer as a schema, by which one in another form is noticed. */
export interface Documented extends Operation {
  readonly documented?: Schema.Top;
}
/** One operation with the schemas its contract takes. */
export interface WithSchemas {
  readonly operation: Documented;
  readonly input: Schema.Codec<Given, unknown>;
  readonly output: Schema.Codec<unknown, unknown>;
}

const ROOT_FIELDS = {
  account: {
    description:
      "Which connected Atlassian account to use, such as work. Leave out for the default account.",
    type: "string",
  },
  site: {
    description:
      "Which site to use: its name (example), its address (example.atlassian.net) or its cloud id. Leave out when the account reaches one site.",
    type: "string",
  },
};

/** Changes an operation's documented input or answer before its contract is made of it. */
type Change<A> = (schema: A, operation: Operation) => A;

const asIs = <A>(schema: A) => schema;

const SAYS_BLANKED = { blanked: { const: true, description: BLANKED } };

/** A file's answer with the field that says something in it was changed. */
const sayingBlanked = (
  answer: JsonSchema.JsonSchema
): JsonSchema.JsonSchema => ({
  ...answer,
  properties: isObject(answer.properties)
    ? { ...answer.properties, ...SAYS_BLANKED }
    : SAYS_BLANKED,
});

/** What an operation that documents no answer (204) has for its schema. */
const NO_ANSWER = JSON.stringify({ type: "null" });
/**
 * What Atlassian documents, or any other JSON. A change has gone out by the time its answer is read, so
 * an answer in another form must not fail the call: whoever reads a failure sends the change again.
 */
const orAsItCame = (
  { file }: Operation,
  answer: JsonSchema.JsonSchema
): JsonSchema.JsonSchema =>
  file || JSON.stringify(answer) === NO_ANSWER
    ? answer
    : { anyOf: [answer, {}] };

/** The operations of `table` with their schemas, in order. */
export const schemasOf = (
  table: OperationTable,
  options: {
    readonly withhold?: readonly Withheld[] | undefined;
    /** Changes the definitions inputs and answers share. */
    readonly defs?: (defs: JsonSchema.Definitions) => JsonSchema.Definitions;
    readonly input?: Change<InputSchema>;
    readonly output?: Change<JsonSchema.JsonSchema>;
  }
): WithSchemas[] => {
  const { input: changeInput = asIs, output: changeAnswer = asIs } = options;
  const answers = answersOf(table, options.withhold ?? []);
  const inputs = table.operations.map((operation) => {
    const changed = changeInput(operation.input, operation);
    return {
      ...changed,
      properties: {
        ...ROOT_FIELDS,
        ...changed.properties,
      },
    };
  });
  const outputs = table.operations.map((operation, index) => {
    const documented = answers.outputs[index] ?? operation.output;
    const answer = orAsItCame(operation, documented);
    return changeAnswer(
      operation.file
        ? sayingBlanked(answer)
        : begunSchema(table, operation, answer),
      operation
    );
  });
  // Inputs and answers in one import, so the definitions they share are read once.
  const imported = SchemaRepresentation.fromJsonSchemaMultiDocument(
    {
      definitions: options.defs?.(answers.defs) ?? answers.defs,
      dialect: "draft-2020-12",
      schemas: [
        inputs[0] ?? {},
        ...inputs.slice(1),
        ...outputs,
        ...answers.outputs,
      ],
    },
    { patterns: "ignore" }
  );
  const count = table.operations.length;
  return table.operations.map((operation, index) => {
    const input = imported[index] ?? Schema.Record(Schema.String, Schema.Json);
    const output = imported[count + index] ?? Schema.Json;
    const documented = imported[2 * count + index] ?? Schema.Json;
    return {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- imported from the operation's documented parameters, an object of them; the handler reads it as one
      input: input as Schema.Codec<Given, unknown>,
      operation: { ...operation, documented },
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- imported from the operation's documented answer, read leniently; JSON either way
      output: output.annotate({
        description: `Atlassian's answer to ${operation.operationId}, as its documentation describes it: nothing in it is promised, any value may be null, and an answer in another form is passed on as it came.`,
      }) as Schema.Codec<unknown, unknown>,
    };
  });
};
