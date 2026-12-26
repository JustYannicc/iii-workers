// A handler that succeeded and whose answer its own contract does not take. The function ran, so its
// caller has to hear that and not a crash, which reads as if nothing had happened and invites a second
// call. The words name the field and nothing of what stood there.
import { Option, Predicate, Schema, SchemaIssue } from "effect";

import type { FunctionSpec } from "./contract.ts";
import { jsonFormat } from "./json-format.ts";

/** The code a caller gets for it. */
export const ANSWER_UNWRITTEN = "answer_unwritten";

const isList = (value: Schema.Json): value is Schema.JsonArray =>
  Array.isArray(value);
const isRecord = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value);

type Answering<O> = FunctionSpec<unknown, O, unknown>;
type Raised = Schema.SchemaError | undefined;

/** Every field name a contract's JSON Schema declares, at any depth. */
const declaredIn = (format: Schema.Json): readonly string[] => {
  if (!isRecord(format)) {
    return isList(format) ? format.flatMap(declaredIn) : [];
  }
  return Object.entries(format).flatMap(([key, value]) => [
    ...(key === "properties" && isRecord(value) ? Object.keys(value) : []),
    ...declaredIn(value),
  ]);
};

const formatted = SchemaIssue.makeFormatterStandardSchemaV1();

/**
 * Where in the answer it did not fit, such as `items[2].name`. A key the contract does not write itself
 * (a record's, which can be a person's word) stands as `[…]`, and so does a number that is no position in
 * a list of the answer: a check can name any value as its place. Empty for the answer as a whole.
 */
const placeOf = <O>(
  spec: Answering<O>,
  { issue }: Schema.SchemaError,
  answer: O
): string => {
  const [first] = formatted(issue).issues;
  const declared = new Set(
    declaredIn(
      Option.getOrElse(
        Schema.decodeUnknownOption(Schema.Json)(jsonFormat(spec.output)),
        () => null
      )
    )
  );
  let place = "";
  let at: unknown = answer;
  for (const step of first?.path ?? []) {
    const key = Predicate.hasProperty(step, "key") ? step.key : step;
    if (Predicate.isNumber(key)) {
      place += Array.isArray(at) && key in at ? `[${key}]` : "[…]";
    } else {
      place += Predicate.isString(key) && declared.has(key) ? `.${key}` : "[…]";
    }
    at = Predicate.hasProperty(at, key) ? at[key] : undefined;
  }
  return place.replace(/^\./u, "");
};

const saidOf = <O>(spec: Answering<O>, raised: Raised, given: O): string => {
  let place = "";
  try {
    place = raised === undefined ? "" : placeOf(spec, raised, given);
  } catch {
    // A check's own message can throw, and so can reading the answer: the place is left out.
  }
  const answer = `its answer could not be written as its contract has it${place === "" ? "" : ` (at ${place})`}`;
  return spec.readOnly === true
    ? `${spec.id} read what it was asked for, and ${answer}: it only reads, so it may be called again`
    : `${spec.id} ran, and ${answer}: what it was asked to do may be done, so look before calling it again`;
};

/** The worker's fault, so a defect: its record says so, in words that hold nothing of the answer. */
export class UnwrittenAnswerError extends Error {
  override readonly name = "UnwrittenAnswerError";
}

/** The error for `given`, a finished handler's answer that `spec` does not take. */
export const unwrittenAnswer = <O>(
  spec: Answering<O>,
  raised: Raised,
  given: O
) => new UnwrittenAnswerError(saidOf(spec, raised, given));
