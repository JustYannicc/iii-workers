// For a worker's tests, through `person-approval/testing`: whether every field a call that asks can
// give is in the line the person reads. A contract's input is gone through field by field, those
// inside its lists and objects too, so a new field fails until the line says it, or the test says
// what else holds it.
import { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";

import { REFUSED } from "./line.ts";

const SHOWN = 256;

type Json = typeof Schema.Json.Type;
const isList = Schema.is(Schema.Array(Schema.Json));
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const jsonOf = Schema.decodeUnknownSync(Schema.Json);
const isRefused = (line: string) => line.startsWith(REFUSED);

/** Every property a JSON schema names, at any depth. */
const propertiesOf = (schema: Json): readonly string[] => {
  if (isList(schema)) {
    return schema.flatMap(propertiesOf);
  }
  if (!isObject(schema)) {
    return [];
  }
  return Object.entries(schema).flatMap(([key, value]) => [
    ...(key === "properties" && isObject(value) ? Object.keys(value) : []),
    ...propertiesOf(value),
  ]);
};

/** Every key a value has, at any depth. */
const keysOf = (value: Json): readonly string[] => {
  if (isList(value)) {
    return value.flatMap(keysOf);
  }
  return isObject(value)
    ? Object.entries(value).flatMap(([key, each]) => [key, ...keysOf(each)])
    : [];
};

export interface LineFields<I, O, E> {
  readonly contract: FunctionSpec<I, O, E>;
  /** The line of a call, as the worker's describe function answers it. */
  readonly lineOf: (input: NoInfer<I>) => Promise<string>;
  /** A call as it could be made. */
  readonly plain: NoInfer<I>;
  /** What makes its line a long one. */
  readonly crowd: Partial<NoInfer<I>>;
  /** Changes of `plain`, each of which has to read otherwise than it and than every other. */
  readonly samples: readonly Partial<NoInfer<I>>[];
  /** The fields the line leaves out, each with what holds it instead. */
  readonly held: Readonly<Record<string, string>>;
}

/**
 * What is wrong: a field no sample gives and nothing holds, a sample the line does not tell apart,
 * or a call whose line says it will be refused and which the contract takes all the same.
 */
export const unshownFields = async <I extends object, O, E>({
  contract,
  crowd,
  held,
  lineOf,
  plain,
  samples,
}: LineFields<I, O, E>): Promise<string[]> => {
  const { definitions, schema } = Schema.toJsonSchemaDocument(contract.input);
  const known = new Set([...Object.keys(held), ...keysOf(jsonOf(samples))]);
  const missing = [
    ...new Set(propertiesOf(jsonOf([schema, definitions]))),
  ].filter((name) => !known.has(name));
  const [usual = "", ...lines] = await Promise.all(
    [plain, ...samples.map((sample) => ({ ...plain, ...sample }))].map(lineOf)
  );
  const crowded = { ...plain, ...crowd };
  const [long = "", ...longs] = await Promise.all(
    [crowded, ...samples.map((sample) => ({ ...crowded, ...sample }))].map(
      lineOf
    )
  );
  const takes = Schema.is(contract.input);
  const earlier = new Set([usual]);
  return [
    ...missing.map(
      (name) => `${contract.id}: no sample gives ${name}, and nothing holds it`
    ),
    ...(isRefused(usual) ? [`${contract.id}: the plain call is refused`] : []),
    ...samples.flatMap((sample, at) => {
      const what = `${contract.id} with ${JSON.stringify(sample)}`;
      const line = lines[at] ?? "";
      const beside = longs[at] ?? "";
      const isNews = !earlier.has(line) && !isRefused(line);
      earlier.add(line);
      return [
        ...(isNews ? [] : [`${what} reads as another call: ${line}`]),
        ...(beside.length <= SHOWN && (beside !== long || isRefused(beside))
          ? []
          : [`${what} is not in the line beside a long text: ${beside}`]),
        ...(isRefused(beside) && takes({ ...crowded, ...sample })
          ? [
              `${what} says that it will be refused, but its contract takes it. Fix: the input of asked(<its struct>, <its line>)`,
            ]
          : []),
      ];
    }),
  ];
};
