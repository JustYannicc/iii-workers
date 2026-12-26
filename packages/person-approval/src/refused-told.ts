// For a worker's tests, through `person-approval/testing`: whether its describe function says of exactly
// those calls that they are refused whatever the person says which its function refuses. It is tried on calls
// a test gives and on what is made of them: a field missing, one too many, and texts no line has room for.
import { Option, Schema } from "effect";
import type { AnySpec } from "iii-effect/contract";

import { refusalSaid } from "./refused-said.ts";

type Json = typeof Schema.Json.Type;
const isText = Schema.is(Schema.String);
const isList = Schema.is(Schema.Array(Schema.Json));
const Fields = Schema.Record(Schema.String, Schema.Json);
const isObject = Schema.is(Fields);
const isArguments = Schema.is(
  Schema.Struct({ arguments: Schema.ObjectKeyword })
);

/** A field no function takes. */
const STRANGER = "a_stranger";
const withField = (call: typeof Fields.Type, name: string, value: Json) =>
  Object.fromEntries([...Object.entries(call), [name, value]]);
const withStranger = (value: Json): Json =>
  isObject(value) ? withField(value, STRANGER, "q") : value;
/** Longer than any line: in words, in one word, or as an address where the text is one. */
const longFor = (text: string): readonly string[] =>
  text.includes("@")
    ? [`${"w".repeat(400)}@example.com`]
    : ["word ".repeat(80), "w".repeat(400)];
/** The same with one of its texts too long, each in turn: an id beside it still has to be one. */
const withLongTexts = (value: Json): readonly Json[] => {
  if (isText(value)) {
    return longFor(value);
  }
  if (isList(value)) {
    return value.flatMap((each, at) =>
      withLongTexts(each).map((long) => value.with(at, long))
    );
  }
  return isObject(value)
    ? Object.entries(value).flatMap(([name, each]) =>
        withLongTexts(each).map((long) => withField(value, name, long))
      )
    : [];
};

/** A call as it is, and what is made of it, one thing at a time. */
const madeOf = (call: Json): readonly Json[] =>
  isObject(call)
    ? [
        call,
        withStranger(call),
        {},
        ...withLongTexts(call),
        ...Object.entries(call).flatMap(([name, value]) => [
          Object.fromEntries(
            Object.entries(call).filter(([other]) => other !== name)
          ),
          withField(call, name, withStranger(value)),
        ]),
      ]
    : [call];

export interface Told {
  /** Calls the function takes, as they are sent. */
  readonly calls: readonly unknown[];
  readonly contract: Pick<AnySpec, "id" | "input">;
  readonly describe: Pick<AnySpec, "id" | "input">;
}

/**
 * What is wrong: a call that is said to be refused while the function takes it, since nobody would ever be
 * asked about it, or one it refuses that nothing is said of. Also when no call was taken, or none refused:
 * then nothing was tried. A call the describe function cannot read is left out, since it says nothing.
 */
export const toldOtherwise = ({
  calls,
  contract,
  describe,
}: Told): readonly string[] => {
  const take = Schema.decodeUnknownOption(contract.input);
  const read = Schema.decodeUnknownOption(describe.input);
  const seen = new Set<boolean>();
  const problems = calls
    .flatMap((given) => madeOf(Schema.decodeUnknownSync(Schema.Json)(given)))
    .flatMap((given) => {
      const known = Option.getOrUndefined(read({ arguments: given }));
      if (!isArguments(known)) {
        return [];
      }
      const why = refusalSaid(describe, known.arguments);
      const isTaken = Option.isSome(take(given));
      seen.add(isTaken);
      return isTaken === (why === undefined)
        ? []
        : [
            `${contract.id} ${isTaken ? `takes a call that is said to be refused (${why})` : "refuses a call that nothing is said of"}: ${JSON.stringify(given)}`,
          ];
    });
  return seen.size === 2
    ? problems
    : [
        ...problems,
        `${contract.id}: ${seen.has(true) ? "no call was refused" : "no call was taken"}, so nothing was tried`,
      ];
};
