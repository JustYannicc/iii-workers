// For a worker's tests, through `person-approval/testing`: whether its describe function says of exactly
// those calls that they are refused whatever the person says which its function refuses, and whether the line
// the person reads says the same. It is tried on calls a test gives and on what is made of them, at every
// depth: a field missing, one too many, and texts no line has room for.
import { Option, Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import type { AnySpec } from "iii-effect/contract";

import { strayLine } from "./line-asked.ts";
import type { AnyCall } from "./line-made.ts";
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
/** Longer than any line: in words, in one word, and as an address too where the text is one. */
const longFor = (text: string): readonly string[] => [
  "word ".repeat(80),
  "w".repeat(400),
  ...(text.includes("@") ? [`${"w".repeat(400)}@example.com`] : []),
];

/** What is made of a call: one thing in it otherwise at a time, so that an id beside it still is one. */
const madeOf = (value: Json): readonly Json[] => {
  if (isText(value)) {
    return longFor(value);
  }
  if (isList(value)) {
    return value.flatMap((each, at) =>
      madeOf(each).map((made) => value.with(at, made))
    );
  }
  return isObject(value)
    ? [
        withField(value, STRANGER, "q"),
        ...Object.entries(value).flatMap(([name, each]) => [
          Object.fromEntries(
            Object.entries(value).filter(([other]) => other !== name)
          ),
          ...madeOf(each).map((made) => withField(value, name, made)),
        ]),
      ]
    : [];
};

/** How a line says that the call is refused, in capitals or not. */
const SAYS_REFUSED = /\bwill be refused\b/iu;
/** The line beside a describe contract, where the worker keeps it there. */
const hasLine = Schema.is(
  Schema.Struct({
    line: Schema.declare(
      (given): given is (call: AnyCall) => string => typeof given === "function"
    ),
  })
);

export interface Told {
  /** Calls the function takes, as they are sent. */
  readonly calls: readonly unknown[];
  readonly contract: Pick<AnySpec, "id" | "input">;
  readonly describe: Pick<AnySpec, "id" | "input">;
  /** What the person reads of each of these calls, as sent; the `line` beside the describe contract unless given. */
  readonly lines?: (
    calls: readonly Json[]
  ) => Promise<readonly string[]> | readonly string[];
}

/**
 * What is wrong: a call that is said to be refused while the function takes it, since nobody would ever be
 * asked about it, one it refuses that nothing is said of, or one whose line tells the person otherwise. Also
 * when no call was taken, or none refused: then nothing was tried. A call the describe function cannot read
 * is left out, since it says nothing.
 */
export const toldOtherwise = async ({
  calls,
  contract,
  describe,
  lines,
}: Told): Promise<readonly string[]> => {
  const take = Schema.decodeUnknownOption(contract.input);
  const read = Schema.decodeUnknownOption(describe.input);
  const tried = calls
    .map((given) => Schema.decodeUnknownSync(Schema.Json)(given))
    .flatMap((given) => [given, {}, ...madeOf(given)])
    .flatMap((given) => {
      const known = Option.getOrUndefined(read({ arguments: given }));
      return isArguments(known)
        ? [
            {
              call: known.arguments,
              given,
              isTaken: Option.isSome(take(given)),
              why: refusalSaid(describe, known.arguments),
            },
          ]
        : [];
    });
  const said =
    lines === undefined && hasLine(describe)
      ? tried.map(({ call }) => strayLine(call) ?? describe.line(call))
      : await lines?.(tried.map(({ given }) => given));
  const problems = tried.flatMap(({ given, isTaken, why }, at) => {
    const line = said?.[at];
    const isRead = line === undefined ? !isTaken : SAYS_REFUSED.test(line);
    return [
      ...(isTaken && why !== undefined
        ? [`takes a call that is said to be refused (${why})`]
        : []),
      ...(!isTaken && why === undefined
        ? ["refuses a call that nothing is said of"]
        : []),
      ...(isTaken && isRead
        ? [`takes a call the person reads is refused (${line})`]
        : []),
      ...(!isTaken && !isRead
        ? [`refuses a call the person reads as any other (${line})`]
        : []),
    ].map((problem) => `${contract.id} ${problem}: ${JSON.stringify(given)}`);
  });
  const isEach = (isTaken: boolean) =>
    tried.some((one) => one.isTaken === isTaken);
  return isEach(true) && isEach(false)
    ? problems
    : [
        ...problems,
        `${contract.id}: ${isEach(true) ? "no call was refused" : "no call was taken"}, so nothing was tried`,
      ];
};

/** The describe function as the gate calls it: with any call, and what it answers of it. */
export const asTheGateAsks = (describe: { readonly id: string }) =>
  defineFunction({
    description: "The same function, for a caller without its contract.",
    id: describe.id,
    input: Schema.Struct({ arguments: Schema.Json }),
    output: Schema.Struct({
      refused: Schema.optionalKey(Schema.String),
      summary: Schema.String,
    }),
    readOnly: true,
  });
