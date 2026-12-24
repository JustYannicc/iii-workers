// For a worker's tests, through `person-approval/testing`: whether every field a call that asks can
// give is in the line the person reads. A contract's input is gone through field by field, those
// inside its lists and objects too, so a new field fails until the line says it, or the test says
// what else holds it.
import { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";

import { REFUSED } from "./line-asked.ts";
import { SHOWN } from "./line-words.ts";

type Json = typeof Schema.Json.Type;
const isList = Schema.is(Schema.Array(Schema.Json));
const isText = Schema.is(Schema.String);
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const jsonOf = Schema.decodeUnknownSync(Schema.Json);
const isRefused = (line: string) => line.startsWith(REFUSED);

/** The schema a reference points to, or the schema itself. */
const followed = (schema: Json, definitions: Json): Json => {
  if (!isObject(schema) || !isObject(definitions)) {
    return schema;
  }
  const name = isText(schema.$ref) ? schema.$ref.split("/").at(-1) : undefined;
  return name === undefined ? schema : (definitions[name] ?? schema);
};

/**
 * Where a JSON schema has fields that hold something themselves, each by its path: `to.address`,
 * `guests[].name`. A field that can say one thing only, such as the kind of a union's member, is left
 * out unless its members say others.
 */
const leavesOf = (root: Json, definitions: Json): readonly string[] => {
  const leaves = new Set<string>();
  const said = new Map<string, Set<string>>();
  const walk = (given: Json, at: string, inside: readonly Json[]) => {
    const schema = followed(given, definitions);
    if (!isObject(schema) || inside.includes(schema)) {
      return;
    }
    const deeper = [...inside, schema];
    const { items, properties } = schema;
    const members = [schema.anyOf, schema.oneOf, schema.allOf].flatMap((one) =>
      isList(one) ? one : []
    );
    for (const member of members) {
      walk(member, at, deeper);
    }
    if (isObject(properties) && Object.keys(properties).length > 0) {
      for (const [name, each] of Object.entries(properties)) {
        walk(each, at === "" ? name : `${at}.${name}`, deeper);
      }
    } else if (isObject(items)) {
      walk(items, `${at}[]`, deeper);
    } else if (isList(schema.enum) && schema.enum.length === 1) {
      const values = said.get(at) ?? new Set();
      said.set(at, values.add(JSON.stringify(schema.enum)));
    } else if (at !== "" && members.length === 0 && schema.type !== "null") {
      leaves.add(at);
    }
  };
  walk(root, "", []);
  for (const [at, values] of said) {
    if (values.size > 1) {
      leaves.add(at);
    }
  }
  return [...leaves];
};

/** Every place in a value that holds something itself, by its path. */
const placesIn = (value: Json, at: string): readonly string[] => {
  if (isList(value) && value.length > 0) {
    return value.flatMap((each) => placesIn(each, `${at}[]`));
  }
  if (isObject(value) && Object.keys(value).length > 0) {
    return Object.entries(value).flatMap(([name, each]) =>
      placesIn(each, at === "" ? name : `${at}.${name}`)
    );
  }
  return [at];
};

/** The places at which two values differ. */
const apart = (one: Json, other: Json, at = ""): readonly string[] => {
  if (isList(one) && isList(other)) {
    const [short, long] =
      one.length < other.length ? [one, other] : [other, one];
    return long.flatMap((each, index) => {
      const beside = short[index];
      return beside === undefined
        ? placesIn(each, `${at}[]`)
        : apart(each, beside, `${at}[]`);
    });
  }
  if (isObject(one) && isObject(other)) {
    const names = new Set([...Object.keys(one), ...Object.keys(other)]);
    return [...names].flatMap((name) => {
      const path = at === "" ? name : `${at}.${name}`;
      const [mine, theirs] = [one[name], other[name]];
      if (mine === undefined || theirs === undefined) {
        return placesIn(mine ?? theirs ?? null, path);
      }
      return apart(mine, theirs, path);
    });
  }
  return JSON.stringify(one) === JSON.stringify(other) ? [] : [at];
};

/** Whether a path is that field, or something in it. */
const isWithin = (path: string, field: string) =>
  path === field ||
  path.startsWith(`${field}.`) ||
  path.startsWith(`${field}[`);

export interface LineFields<I, O, E> {
  readonly contract: FunctionSpec<I, O, E>;
  /** The line of a call, as the worker's describe function answers it. */
  readonly lineOf: (input: NoInfer<I>) => Promise<string>;
  /** A call as it could be made. */
  readonly plain: NoInfer<I>;
  /** What makes its line a long one. */
  readonly crowd: Partial<NoInfer<I>>;
  /**
   * Changes of `plain`, each of which has to read otherwise than it and than every other. For each
   * field there have to be two calls, `plain` among them, that differ in it alone.
   */
  readonly samples: readonly Partial<NoInfer<I>>[];
  /** The fields the line leaves out, by their path (`seen.selection`), each with what holds it instead. */
  readonly held: Readonly<Record<string, string>>;
}

/**
 * What is wrong: a field that no two calls show to be in the line and nothing holds, a sample the
 * line does not tell apart, or a call whose line says it will be refused and which the contract
 * takes all the same.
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
  const leaves = leavesOf(jsonOf(schema), jsonOf(definitions));
  const calls = [plain, ...samples.map((sample) => ({ ...plain, ...sample }))];
  const [usual = "", ...lines] = await Promise.all(calls.map(lineOf));
  const read = calls.map((call, at) => ({
    line: [usual, ...lines][at] ?? "",
    sent: jsonOf(Schema.encodeSync(contract.input)(call)),
  }));
  const shown = new Set(
    read.flatMap((one, at) =>
      read.slice(at + 1).flatMap((other) => {
        const places = apart(one.sent, other.sent);
        const fields = leaves.filter((leaf) =>
          places.some((path) => isWithin(path, leaf) || isWithin(leaf, path))
        );
        return fields.length === 1 &&
          one.line !== other.line &&
          !isRefused(one.line) &&
          !isRefused(other.line)
          ? fields
          : [];
      })
    )
  );
  const holds = Object.keys(held);
  const missing = leaves.filter(
    (leaf) => !shown.has(leaf) && !holds.some((path) => isWithin(leaf, path))
  );
  const unknown = holds.filter(
    (path) => !leaves.some((leaf) => isWithin(leaf, path))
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
      (path) =>
        `${contract.id}: no two calls that differ in ${path} alone read differently, and nothing holds it`
    ),
    ...unknown.map((path) => `${contract.id}: held names no field ${path}`),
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
