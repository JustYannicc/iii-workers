// What the engine says of the functions an automation names: their schemas and their marks.
import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import type { FunctionFacts } from "./check.ts";
import { isList, isObject } from "./values.ts";
import { saysOpened } from "./where.ts";

const Arguments = Schema.Struct({
  additionalProperties: Schema.optionalKey(Schema.Unknown),
  properties: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  required: Schema.optionalKey(Schema.Array(Schema.String)),
});
const readArguments = Schema.decodeUnknownOption(Arguments);

const Named = Schema.Struct({
  properties: Schema.Record(Schema.String, Schema.Json),
});
const readNamed = Schema.decodeUnknownOption(Named);

/** Every argument's name in a schema, however deep. */
const namesIn = (schema: Schema.Json): readonly string[] => {
  if (isList(schema)) {
    return schema.flatMap(namesIn);
  }
  return isObject(schema)
    ? [
        ...Object.keys(
          Option.getOrUndefined(readNamed(schema))?.properties ?? {}
        ),
        ...Object.values(schema).flatMap(namesIn),
      ]
    : [];
};

/** The engine takes this many ids in one question. */
const BATCH = 32;
export const functionsInfo = defineFunction({
  description: "Functions' schemas, several at once.",
  id: "engine::functions::info",
  input: Schema.Struct({ function_ids: Schema.Array(Schema.String) }),
  output: Schema.Struct({
    functions: Schema.Array(
      Schema.Struct({
        args_format: Schema.optionalKey(Schema.Json),
        error: Schema.optionalKey(Schema.NullOr(Schema.String)),
        function_id: Schema.String,
        metadata: Schema.optionalKey(
          Schema.NullOr(Schema.Record(Schema.String, Schema.Json))
        ),
        private: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
        request_schema: Schema.optionalKey(Schema.Json),
        response_schema: Schema.optionalKey(Schema.Json),
      })
    ),
  }),
});

const factsOf = (
  fn: (typeof functionsInfo.output.Type)["functions"][number]
): FunctionFacts => {
  const takesThese = Option.getOrUndefined(readArguments(fn.request_schema));
  const isPrivate = fn.private === true;
  const gives = (isPrivate ? fn.request_schema : fn.response_schema) ?? {};
  const facts = {
    gives,
    needs: takesThese?.required ?? [],
    opens:
      !isObject(fn.request_schema) ||
      namesIn(fn.request_schema).some(saysOpened),
    private: isPrivate,
    // A read that says it does something in the person's name as well is no read.
    onlyReads:
      fn.metadata?.read_only === true &&
      (fn.metadata.on_behalf ?? undefined) === undefined,
    staysWithPerson: fn.metadata?.on_behalf === "nobody_else",
    tellsPerson: fn.metadata?.on_behalf === "sends_to_person",
    watchedWith:
      Option.getOrUndefined(readArguments(fn.args_format))?.required ?? [],
  };
  const named = takesThese?.properties;
  // Fields a schema does not list are refused only by one that says it lists them all; an event's
  // listed fields are the ones to filter on.
  return named !== undefined &&
    (takesThese?.additionalProperties === false || isPrivate)
    ? { ...facts, takes: Object.keys(named) }
    : facts;
};

/** What the engine knows of these functions now; one it does not know is left out. */
export const readFacts = (ids: readonly string[]) =>
  Effect.gen(function* readAll() {
    const facts = new Map<string, FunctionFacts>();
    for (let at = 0; at < ids.length; at += BATCH) {
      const { functions } = yield* call(functionsInfo, {
        function_ids: ids.slice(at, at + BATCH),
      });
      for (const fn of functions) {
        if ((fn.error ?? undefined) === undefined) {
          facts.set(fn.function_id, factsOf(fn));
        }
      }
    }
    return facts;
  });
