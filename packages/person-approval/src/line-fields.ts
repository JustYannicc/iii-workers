// For a worker's tests, through `person-approval/testing`: whether every field a call that asks can
// give is in the line the person reads. A contract's input is gone through field by field, those
// inside its lists and objects too, so a new field fails until the line says it, or the test says
// what else holds it.
import { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";

import { lineHeldTo, REFUSED } from "./line-asked.ts";
import { SHOWN } from "./line-words.ts";

type Json = typeof Schema.Json.Type;
const isList = Schema.is(Schema.Array(Schema.Json));
const isText = Schema.is(Schema.String);
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const jsonOf = Schema.decodeUnknownSync(Schema.Json);
const isRefused = (line: string) => line.startsWith(REFUSED);

/**
 * Where a field stands: its names, `[]` for any place in a list and `*` for any name in a record.
 * It is written `guests[].name`, `labels.*.color`. What a record's entries are called is a field of its
 * own, `labels.(name)`.
 */
type Path = readonly string[];

const ENTRY_NAME = "(name)";

const written = (path: Path) => path.join(".").replaceAll(".[]", "[]");
const readPath = (text: string): Path =>
  text.replaceAll("[]", ".[]").split(".");

/** What a JSON schema is read with: those it names, and where the walk has been. */
interface Within {
  readonly at: Path;
  readonly definitions: Readonly<Record<string, Json>>;
  /** The named schemas around this one, as often as they are. */
  readonly inside: readonly string[];
}

/** How often a schema that contains itself is gone into: what holds for the second holds below it. */
const DEEP = 2;

/** The schema a reference points to; undefined when it was gone into often enough. */
const followed = (schema: Json, within: Within) => {
  if (!isObject(schema) || !isText(schema.$ref)) {
    return { schema, within };
  }
  const name = decodeURIComponent(schema.$ref.split("/").at(-1) ?? "")
    .replaceAll("~1", "/")
    .replaceAll("~0", "~");
  const { definitions, inside } = within;
  return inside.filter((one) => one === name).length >= DEEP
    ? undefined
    : {
        schema: definitions[name] ?? null,
        within: { ...within, inside: [...inside, name] },
      };
};

/** A place in a schema that holds something itself; `only` when it can say that one thing alone. */
interface Leaf {
  readonly at: Path;
  readonly only?: string;
}

/** The places in a JSON schema that hold something themselves. */
const leavesIn = (given: Json, around: Within): readonly Leaf[] => {
  const found = followed(given, around);
  if (found === undefined || !isObject(found.schema)) {
    return [];
  }
  const { schema, within } = found;
  const { at } = within;
  const inside = (next: Json, name: string) =>
    leavesIn(next, { ...within, at: [...at, name] });
  const members = [schema.anyOf, schema.oneOf, schema.allOf].flatMap((one) =>
    isList(one) ? one : []
  );
  const records = [
    schema.additionalProperties,
    ...(isObject(schema.patternProperties)
      ? Object.values(schema.patternProperties)
      : []),
  ].filter((one) => isObject(one) && Object.keys(one).length > 0);
  const named = Object.entries(
    isObject(schema.properties) ? schema.properties : {}
  );
  const listed = [
    ...(isObject(schema.items) ? [schema.items] : []),
    ...(isList(schema.prefixItems) ? schema.prefixItems : []),
  ];
  // A struct without fields says nothing, and null no more than that there is none.
  const isMade =
    [members, records, named, listed].some(({ length }) => length > 0) ||
    schema.not !== undefined ||
    schema.type === "null";
  if (isMade) {
    return [
      ...members.flatMap((member) => leavesIn(member, within)),
      ...named.flatMap(([name, each]) => inside(each, name)),
      ...records.flatMap((each) => inside(each ?? null, "*")),
      ...(records.length > 0 ? [{ at: [...at, ENTRY_NAME] }] : []),
      ...listed.flatMap((each) => inside(each, "[]")),
    ];
  }
  const { const: one, enum: some } = schema;
  const said = isList(some) && some.length === 1 ? some[0] : one;
  return [said === undefined ? { at } : { at, only: JSON.stringify(said) }];
};

/**
 * Where a JSON schema has fields that hold something themselves. One that can say one thing only,
 * such as the kind of a union's member, is left out unless its members say others.
 */
const fieldsOf = (schema: Json, definitions: Json): readonly Path[] => {
  const leaves = leavesIn(schema, {
    at: [],
    definitions: isObject(definitions) ? definitions : {},
    inside: [],
  }).filter(({ at }) => at.length > 0);
  const fields = new Map<string, { at: Path; says: Set<string | undefined> }>();
  for (const { at, only } of leaves) {
    const field = fields.get(written(at)) ?? { at, says: new Set() };
    field.says.add(only);
    fields.set(written(at), field);
  }
  return [...fields.values()].flatMap(({ at, says }) =>
    says.size > 1 || says.has(undefined) ? [at] : []
  );
};

/** Every place in a value that holds something itself. */
const placesIn = (value: Json, at: Path): readonly Path[] => {
  if (isList(value) && value.length > 0) {
    return value.flatMap((each) => placesIn(each, [...at, "[]"]));
  }
  if (isObject(value) && Object.keys(value).length > 0) {
    return Object.entries(value).flatMap(([name, each]) =>
      placesIn(each, [...at, name])
    );
  }
  return [at];
};

/** Whether two objects hold the same under other names. */
const isRenamed = (
  one: Readonly<Record<string, Json>>,
  other: Readonly<Record<string, Json>>
) => {
  const held = (all: Readonly<Record<string, Json>>) =>
    JSON.stringify(
      Object.values(all)
        .map((each) => JSON.stringify(each))
        .toSorted()
    );
  return (
    Object.keys(one).some((name) => other[name] === undefined) &&
    held(one) === held(other)
  );
};

/** The places at which two values differ. */
const apart = (one: Json, other: Json, at: Path = []): readonly Path[] => {
  if (isList(one) && isList(other)) {
    const [short, long] =
      one.length < other.length ? [one, other] : [other, one];
    return long.flatMap((each, index) => {
      const beside = short[index];
      return beside === undefined
        ? placesIn(each, [...at, "[]"])
        : apart(each, beside, [...at, "[]"]);
    });
  }
  if (isObject(one) && isObject(other)) {
    const names = new Set([...Object.keys(one), ...Object.keys(other)]);
    const called = [...names].some(
      (name) => one[name] === undefined || other[name] === undefined
    )
      ? [[...at, ENTRY_NAME]]
      : [];
    if (isRenamed(one, other)) {
      return called;
    }
    const held = [...names].flatMap((name) => {
      const [mine, theirs] = [one[name], other[name]];
      if (mine === undefined || theirs === undefined) {
        return placesIn(mine ?? theirs ?? null, [...at, name]);
      }
      return apart(mine, theirs, [...at, name]);
    });
    return [...held, ...called];
  }
  return JSON.stringify(one) === JSON.stringify(other) ? [] : [at];
};

/** Whether one path leads to the other, or into it: as far as both go, they go the same way. */
const sameWay = (one: Path, other: Path) =>
  one
    .slice(0, other.length)
    .every(
      (name, index) =>
        name === other[index] ||
        ((name === "*" || other[index] === "*") &&
          ![name, other[index]].some(
            (each) => each === "[]" || each === ENTRY_NAME
          ))
    );

/** Whether a field is what `held` names, or stands inside it. */
const isWithin = (field: Path, held: Path) =>
  held.length <= field.length && sameWay(field, held);

/** Whether a field stands for any name of a record where the other is that name of a struct. */
const isVaguer = (field: Path, other: Path) => {
  const at = field.findIndex((name, index) => name !== other[index]);
  return field[at] === "*" && other[at] !== undefined;
};

/** The fields two calls differ in; undefined when they differ where the schema has none. */
const fieldsApart = (
  fields: readonly Path[],
  one: Json,
  other: Json
): ReadonlySet<Path> | undefined => {
  const differ = new Set<Path>();
  for (const place of apart(one, other)) {
    const there = fields.filter((field) => sameWay(field, place));
    // Only a record's names are a field; which of a struct's are there is told by what they hold.
    if (there.length === 0 && place.at(-1) !== ENTRY_NAME) {
      return undefined;
    }
    for (const field of there) {
      if (!there.some((named) => isVaguer(field, named))) {
        differ.add(field);
      }
    }
  }
  return differ;
};

/** Changes of a call; one that is undefined leaves its field out. */
export type Changes<I> = { readonly [K in keyof I]?: I[K] | undefined };

const made = <I extends object>(
  call: I,
  ...changes: readonly (Changes<I> | undefined)[]
): I => {
  const all = { ...call };
  for (const change of changes) {
    Object.assign(all, change);
  }
  for (const [name, value] of Object.entries(all)) {
    if (value === undefined) {
      Reflect.deleteProperty(all, name);
    }
  }
  return all;
};

export interface LineFields<I, O, E> {
  readonly contract: FunctionSpec<I, O, E>;
  /** The line of a call, as the worker's describe function answers it. */
  readonly lineOf: (input: NoInfer<I>) => Promise<string>;
  /** A call as it could be made. */
  readonly plain: NoInfer<I>;
  /** What makes its line a long one. */
  readonly crowd: Changes<NoInfer<I>>;
  /**
   * Changes of `plain`, each of which has to read otherwise than it and than every other. For each
   * field there have to be two calls, `plain` among them, that differ in it alone. One that is
   * undefined leaves its field out.
   */
  readonly samples: readonly Changes<NoInfer<I>>[];
  /** The fields the line leaves out, by their path (`seen.selection`,
   * `labels.*.color` in a record), each with what holds it instead. */
  readonly held: Readonly<Record<string, string>>;
}

/**
 * What is wrong: a field that no two calls show to be in the line and nothing holds, a sample the
 * line does not tell apart, or a contract whose calls are not held to that line, since its input is
 * not the one that `asked` made with it.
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
  const fields = fieldsOf(jsonOf(schema), jsonOf(definitions));
  const calls = [plain, ...samples.map((sample) => made(plain, sample))];
  // A call the contract refuses is compared all the same: its line says why it is.
  const encode = Schema.encodeSync(contract.input, { disableChecks: true });
  const sentOf = (call: I) => jsonOf(encode(call));
  const [usual = "", ...lines] = await Promise.all(calls.map(lineOf));
  const read = calls.map((call, at) => ({
    line: [usual, ...lines][at] ?? "",
    sent: sentOf(call),
  }));
  const shown = new Set(
    read.flatMap((one, at) =>
      read.slice(at + 1).flatMap((other) => {
        const differ = fieldsApart(fields, one.sent, other.sent);
        return differ?.size === 1 &&
          one.line !== other.line &&
          !isRefused(one.line) &&
          !isRefused(other.line)
          ? [...differ]
          : [];
      })
    )
  );
  const holds = Object.keys(held).map(readPath);
  const missing = fields.filter(
    (field) => !shown.has(field) && !holds.some((path) => isWithin(field, path))
  );
  const unknown = holds.filter(
    (path) => !fields.some((field) => isWithin(field, path))
  );
  const crowded = calls.map((call, at) => made(call, crowd, samples[at - 1]));
  const [long = "", ...longs] = await Promise.all(crowded.map(lineOf));
  const line = lineHeldTo(contract.input.ast);
  const isHeld =
    line !== undefined &&
    [...calls, ...crowded].every(
      (call, at) => line(call) === [usual, ...lines, long, ...longs][at]
    );
  const earlier = new Set([usual]);
  return [
    ...(isHeld
      ? []
      : [
          `${contract.id}: its input is not held to the line the person reads, so it takes calls that line does not show. Fix: input: <asked>.input, and the describe function answers <asked>.line, both of the same asked(<its struct>, <its line>)`,
        ]),
    ...missing.map(
      (path) =>
        `${contract.id}: no two calls that differ in ${written(path)} alone read differently, and nothing holds it`
    ),
    ...unknown.map(
      (path) => `${contract.id}: held names no field ${written(path)}`
    ),
    ...(isRefused(usual) ? [`${contract.id}: the plain call is refused`] : []),
    ...samples.flatMap((sample, at) => {
      const what = `${contract.id} with ${JSON.stringify(sample)}`;
      const reads = lines[at] ?? "";
      const beside = longs[at] ?? "";
      const isNews = !earlier.has(reads) && !isRefused(reads);
      earlier.add(reads);
      return [
        ...(isNews ? [] : [`${what} reads as another call: ${reads}`]),
        ...(beside.length <= SHOWN && (beside !== long || isRefused(beside))
          ? []
          : [`${what} is not in the line beside a long text: ${beside}`]),
      ];
    }),
  ];
};
