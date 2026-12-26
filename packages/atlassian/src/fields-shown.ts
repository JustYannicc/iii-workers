// Holds every line to the call it stands for (`atlassian/testing`): each field an asking function
// takes, at any depth, has to change what the person reads. A worker's test gives one full call per
// function; a field added later, to a mark or by Atlassian, fails until the line shows it. And a line
// that says "This will be refused" has to be right: the function refuses that call too.
import { Option, Predicate, Schema } from "effect";

import type { Given } from "./given.ts";
import { takenBy } from "./marks.ts";
import type { Marks } from "./marks.ts";
import { PEOPLE } from "./people.ts";

/** A call that has every field its function takes, by the function's key in the marks. */
export interface Example {
  readonly call: Given;
  /** Another value for a field that takes only some (`body.state`), by its path. */
  readonly others?: Readonly<Record<string, Schema.Json>>;
  /** Another whole call, for a field that cannot change alone (whom a share is for), by its path. */
  readonly instead?: Readonly<Record<string, Given>>;
}

const REFUSED = "This will be refused";

type Path = readonly (number | string)[];

const isRecord = (value: Schema.Json | undefined): value is Schema.JsonObject =>
  Predicate.isObject(value);

const isList = (value: Schema.Json | undefined): value is Schema.JsonArray =>
  Array.isArray(value);

/** `value` with a field nobody takes. */
const withStranger = (value: Schema.JsonObject): Schema.JsonObject =>
  Object.fromEntries([...Object.entries(value), ["aStranger", "q"]]);

/** `value` with what stands at `path` changed; taken away for undefined. */
const changedAt = (
  value: Schema.Json,
  path: Path,
  change: (old: Schema.Json) => Schema.Json | undefined
): Schema.Json => {
  const [step, ...rest] = path;
  if (Array.isArray(value)) {
    return value.flatMap((item: Schema.Json, index) => {
      if (index !== step) {
        return [item];
      }
      const next =
        rest.length === 0 ? change(item) : changedAt(item, rest, change);
      return next === undefined ? [] : [next];
    });
  }
  return isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).flatMap(([name, item]) => {
          if (name !== step) {
            return [[name, item]];
          }
          const next =
            rest.length === 0 ? change(item) : changedAt(item, rest, change);
          return next === undefined ? [] : [[name, next]];
        })
      )
    : value;
};

interface Places {
  readonly leaves: readonly Path[];
  readonly objects: readonly Path[];
}

/** Every place in `value` that holds no other, and every object in it. */
const placesIn = (value: Schema.Json, at: Path = []): Places => {
  const inside = Array.isArray(value)
    ? value.map((item: Schema.Json, index) => placesIn(item, [...at, index]))
    : Object.entries(isRecord(value) ? value : {}).map(([name, item]) =>
        placesIn(item, [...at, name])
      );
  return {
    leaves: inside.length === 0 ? [at] : inside.flatMap(({ leaves }) => leaves),
    objects: [
      ...(isRecord(value) ? [at] : []),
      ...inside.flatMap(({ objects }) => objects),
    ],
  };
};

/** The nearest thing to `old` that is something else: its last letter or digit is another. */
const another = (old: Schema.Json): Schema.Json => {
  if (Predicate.isString(old)) {
    const last = old.slice(-1);
    const next = /\d/u.test(last) ? String((Number(last) + 1) % 10) : "q";
    return `${old.slice(0, -1)}${last === next ? "w" : next}`;
  }
  if (Predicate.isNumber(old)) {
    return old + 1;
  }
  return Predicate.isBoolean(old) ? !old : "q";
};

/** What stands at `path`. */
const standsAt = (value: Schema.Json, path: Path): Schema.Json | undefined => {
  let here: Schema.Json | undefined = value;
  for (const step of path) {
    const held: Schema.Json | undefined = here;
    if (isList(held)) {
      here = held[Number(step)];
    } else {
      here = isRecord(held) ? held[String(step)] : undefined;
    }
  }
  return here;
};

/** Whether `path` lies in a formatted text, which refuses whatever it cannot say. */
const isInText = (call: Schema.Json, path: Path) =>
  path.some((_, index) => {
    const above = standsAt(call, path.slice(0, index));
    return isRecord(above) && above.type === "doc";
  });

/** Whether `path` holds an account id: its place in the line is the person's name. */
const isPerson = (call: Schema.Json, path: Path) => {
  const mention = standsAt(call, path.slice(0, -2));
  return (
    path.at(-1) === PEOPLE ||
    (path.at(-1) === "id" && isRecord(mention) && mention.type === "mention")
  );
};

/** The fields of a call, by their paths. */
const fieldsIn = (call: Given) =>
  placesIn(call).leaves.map((leaf) =>
    leaf.filter((step) => Predicate.isString(step)).join(".")
  );

/** The fields a function takes that none of its examples has. */
const lackedBy = (examples: readonly Example[], taken: readonly string[]) => {
  const fields = examples.flatMap(({ call }) => fieldsIn(call));
  return taken.flatMap((field) =>
    fields.some((each) => each === field || each.startsWith(`${field}.`))
      ? []
      : [`no example has ${field}`]
  );
};

/** What is wrong with one function's line, on one example; `takes` is whether the function takes a call. */
const problemsOf = (
  { call, instead = {}, others = {} }: Example,
  ids: readonly string[],
  line: (given: Given) => string,
  takes: (given: Schema.Json) => boolean
): string[] => {
  const shown = line(call);
  if (shown.startsWith(REFUSED)) {
    return [`its example is refused: ${shown}`];
  }
  const asLine = (value: Schema.Json) => (isRecord(value) ? line(value) : "");
  const { leaves, objects } = placesIn(call);
  return [
    ...leaves.flatMap((leaf) => {
      const path = leaf.join(".");
      const field = leaf.filter((step) => Predicate.isString(step)).join(".");
      // An id's place in the line is its name's, which is tried under `names`.
      if (field === "names" || ids.includes(field) || isPerson(call, leaf)) {
        return [];
      }
      const other = others[path];
      const tried =
        instead[path] ?? changedAt(call, leaf, (old) => other ?? another(old));
      const changed = asLine(tried);
      if (changed.startsWith(REFUSED) && takes(tried)) {
        return [`${path} is said to be refused, and is not`];
      }
      if (changed === shown) {
        return [`${path} does not show`];
      }
      return changed.startsWith(REFUSED) &&
        !path.startsWith("names.") &&
        !isInText(call, leaf)
        ? [`${path} was only tried with a value it does not take; give another`]
        : [];
    }),
    ...objects.flatMap((at) => {
      const path = [...at, "aStranger"].join(".");
      const tried =
        at.length === 0
          ? withStranger(call)
          : changedAt(call, at, (old) =>
              isRecord(old) ? withStranger(old) : old
            );
      const with_ = asLine(tried);
      if (with_.startsWith(REFUSED) && takes(tried)) {
        return [`${path} is said to be refused, and is dropped`];
      }
      return with_ === shown
        ? [`${path} would be sent, or dropped, unseen`]
        : [];
    }),
  ];
};

/**
 * What the lines of `functions` leave out, tried on the examples of every function that asks; empty
 * when everything shows. Give several where one call with every field does not fit a line.
 */
export const unshownFields = <S, F, R>(
  functions: {
    readonly contracts: readonly {
      readonly id: string;
      readonly input: Schema.Top;
    }[];
    readonly marks: Marks<S, F, R>;
    readonly lineOf: (id: string, given: Given) => string | undefined;
  },
  examples: Readonly<Record<string, Example | readonly Example[]>>
): string[] => {
  const asking = Object.entries(functions.marks).flatMap(([key, mark]) =>
    "asks" in mark ? [{ key, mark }] : []
  );
  const keys = new Set(asking.map(({ key }) => key));
  return [
    ...Object.keys(examples).flatMap((key) =>
      keys.has(key) ? [] : [`${key} does not ask, and has an example`]
    ),
    ...asking.flatMap(({ key, mark }) => {
      const found = examples[key];
      const all: readonly Example[] = [found ?? []].flat();
      const contract = functions.contracts.find((each) =>
        each.id.endsWith(`::${key}`)
      );
      if (all.length === 0 || contract === undefined) {
        return [`${key} has no example`];
      }
      const { id } = contract;
      const read = Schema.decodeUnknownOption(
        Schema.make<Schema.Codec<unknown, unknown>>(
          Schema.toCodecJson(contract.input).ast
        )
      );
      const ids = Object.values(mark.asks.names).flatMap((name) => name.of);
      return [
        ...lackedBy(all, takenBy(mark)),
        ...all.flatMap((example) =>
          problemsOf(
            example,
            ids,
            (given) => functions.lineOf(id, given) ?? "",
            (given) => Option.isSome(read(given))
          )
        ),
      ].map((problem) => `${key}: ${problem}`);
    }),
  ];
};
