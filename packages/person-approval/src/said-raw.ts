// For a worker's tests, through `person-approval/testing`: whether every line of a worker writes out what a
// call puts into it. It finds the describe functions the worker's source exports, a new one among them, and
// makes calls from each one's own input, so nobody has to list them.
import { readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { Effect, Exit, Option, Predicate, Schema } from "effect";
import {
  callsFor,
  formatOf,
  jsonOf,
  textFieldsOf,
} from "iii-effect/example-calls";

import { SHOWN } from "./line-words.ts";

type Json = Schema.Json;

type Spec = Parameters<typeof jsonOf>[0];
/** Whatever a module of the worker exports. */
type Exported = typeof Schema.Unknown.Type;
/** What it needs of a describe function, whatever its types. */
interface Describes {
  readonly handler: (
    input: Exported
  ) => Effect.Effect<{ readonly summary: string }>;
  readonly spec: Spec;
}
/** The contract of one, and the line of a call, as its function answers it. */
interface Says {
  readonly lineOf: (call: Json) => Promise<string | undefined>;
  readonly spec: Spec;
}
const isSpec = Schema.is(
  Schema.declare(
    (given): given is Spec =>
      Predicate.isObject(given) &&
      Predicate.isString(given.id) &&
      given.id.endsWith("::describe") &&
      "json" in given
  )
);
const isDescribe = Schema.is(
  Schema.declare(
    (given): given is Describes =>
      Predicate.isObject(given) &&
      Predicate.isFunction(given.handler) &&
      isSpec(given.spec)
  )
);

/** How deep in what a module exports a function is looked for: in a list, or in a record of lists. */
const DEEPEST = 4;
const partsOf = <A>(
  exported: Exported,
  is: (given: Exported) => given is A,
  depth = 0
): readonly A[] => {
  if (is(exported)) {
    return [exported];
  }
  return depth < DEEPEST && Predicate.isObjectOrArray(exported)
    ? Object.values(exported).flatMap((one) => partsOf(one, is, depth + 1))
    : [];
};

/** Not what starts the worker, nor what only its tests use. */
const isSource = (file: string) =>
  file.endsWith(".ts") && file !== "index.ts" && !/\btesting\b/u.test(file);

const modulesIn = async (src: URL): Promise<readonly Exported[]> => {
  const folder = fileURLToPath(src);
  const files = await readdir(folder, { recursive: true });
  return await Promise.all(
    files
      .filter(isSource)
      .map(
        async (file): Promise<Exported> =>
          await import(pathToFileURL(path.join(folder, file)).href)
      )
  );
};

type Step = number | string;
const isList = Schema.is(Schema.Array(Schema.Json));
const isRecord = Schema.is(Schema.JsonObject);

const written = (at: readonly Step[]) =>
  at.map((step) => (Predicate.isNumber(step) ? "[]" : step)).join(".");

/** A place in a call that holds words, and how the call is with others there. */
interface Place {
  readonly at: string;
  readonly isKey: boolean;
  readonly put: (next: string) => Json;
}

/** Where each text of a call stands, and each name of a field: of a record that is the caller's word too. */
const placesIn = (
  value: Json,
  at: readonly Step[] = [],
  put: (next: Json) => Json = (next) => next
): readonly Place[] => {
  if (Predicate.isString(value)) {
    return [{ at: written(at), isKey: false, put }];
  }
  if (isList(value)) {
    return value.flatMap((each, index) =>
      placesIn(each, [...at, index], (next) => put(value.with(index, next)))
    );
  }
  if (!isRecord(value)) {
    return [];
  }
  const fields = Object.entries(value);
  return fields.flatMap(([name, each], index) => [
    {
      at: `${written([...at, name])} (its name)`,
      isKey: true,
      put: (next) => put(Object.fromEntries(fields.with(index, [next, each]))),
    },
    ...placesIn(each, [...at, name], (next) =>
      put(Object.fromEntries(fields.with(index, [name, next])))
    ),
  ]);
};

/** What must not stand in a line as it was given, by what is said of one that does. */
const AS_GIVEN = {
  "a backslash as it was given": String.raw`a\u3164b`,
  "a quote as it was given": 'a"qb',
  "U+202E": "a\u202Eb",
  "U+2800": "a\u2800b",
  "U+3164": "a\u3164b",
  "U+E0041": "a\u{E0041}b",
} as const;
/** What may stand in a text and not in a name: it tells by which rule a value is said. */
const AS_A_TEXT = {
  "U+00A0 as in a text": "a\u00A0b",
  "U+200D as in a text": "a\u{1F469}\u200D\u{1F4BB}b",
} as const;
/** A field that names something, by what it is called. */
const NAMES_SOMETHING = /(?:name|title|label|summary)s?(?:_now)?(?:\.\[\])?$/iu;

/** The backslash is there as JSON has it: doubled. */
const isIn = (line: string, given: string) =>
  line.replaceAll("\\\\", "").includes(given);

const REFUSED = "This will be refused";

/** The line of a call; undefined for one its function does not take. */
const answers = ({ handler, spec }: Describes, call: Json) => {
  const input = Schema.decodeUnknownOption(spec.json.input)({
    arguments: call,
  });
  if (Option.isNone(input)) {
    return;
  }
  const said = Effect.runSyncExit(handler(input.value));
  return Exit.isSuccess(said) ? said.value.summary : undefined;
};

/** Calls of the function a describe function is for, made from what that takes. */
const madeFor = (spec: Spec): readonly Json[] => {
  const whole = formatOf(jsonOf(spec));
  const own = formatOf(formatOf(whole.properties).arguments);
  return [
    ...callsFor(whole).map((call) => call.arguments ?? {}),
    ...callsFor(
      Object.fromEntries([...Object.entries(own), ["$defs", whole.$defs ?? {}]])
    ),
  ];
};

/** The texts a call of that function can have. */
const fieldsOf = (spec: Spec) => {
  const whole = formatOf(jsonOf(spec));
  return new Set(
    [...textFieldsOf(whole)].flatMap((field) =>
      field.startsWith("arguments.") ? [field.slice("arguments.".length)] : []
    )
  );
};

/** A line that says what a call does; one that will be refused does nothing. */
const isActing = (line: string | undefined): line is string =>
  line !== undefined && !line.startsWith(REFUSED);

/** The fields of one call that stand in its line as they were given, and how. */
const rawIn = async (
  { lineOf }: Says,
  call: Json,
  tried: Set<string>
): Promise<readonly { readonly at: string; readonly what: string }[]> => {
  const all = await Promise.all(
    placesIn(call).flatMap(({ at, isKey, put }) =>
      Object.entries({
        ...AS_GIVEN,
        ...(!isKey && NAMES_SOMETHING.test(at) && AS_A_TEXT),
      }).map(async ([what, given]) => {
        const next = put(given);
        const key = JSON.stringify(next);
        if (tried.has(key)) {
          return;
        }
        tried.add(key);
        const line = await lineOf(next);
        return isActing(line) && isIn(line, given) ? { at, what } : undefined;
      })
    )
  );
  return all.filter((one) => one !== undefined);
};

export interface SaidRaw {
  /** Each field whose value stands in a line as it was given: `shop::order: item, a quote as it was given`. */
  readonly problems: readonly string[];
  /**
   * The texts no call had, by function and path: whether they are written out nobody knows. A call in `calls`
   * that has one takes it off. Functions in `untried` are not named again.
   */
  readonly unfilled: readonly string[];
  /** The functions no call could be made for that the person can read whole: give one in `calls`. */
  readonly untried: readonly string[];
}

export interface Tries {
  /**
   * Calls, by the id of the function they are of, where none that its input takes can be made from its
   * schema alone, or a made one has no text in a field.
   */
  readonly calls?: Readonly<Record<string, readonly Json[]>>;
  /** The fields that need no writing out, by function and path (`shop::order item`), each with why. */
  readonly held?: Readonly<Record<string, string>>;
  /** The line of a call, for a worker whose describe functions are served and not exported. */
  readonly lineOf?: (describe: Spec, call: Json) => Promise<string | undefined>;
  /** The worker's source: `new URL("../src/", import.meta.url)`. */
  readonly src: URL;
}

/**
 * Where a line of a worker has what a call puts into it as it was given: what nobody sees, a quote, a
 * backslash, and in a field that names something also what only a text may keep. A test asserts there is
 * nothing. It does not see a value that stands without quotes, nor a describe function the source does not
 * export, and says in `unfilled` which texts it had no call for.
 */
export const saidRaw = async ({
  calls = {},
  held = {},
  lineOf,
  src,
}: Tries): Promise<SaidRaw> => {
  const modules = await modulesIn(src);
  const every: readonly Says[] =
    lineOf === undefined
      ? partsOf(modules, isDescribe, -1).map((one) => ({
          lineOf: async (call) => await Promise.resolve(answers(one, call)),
          spec: one.spec,
        }))
      : partsOf(modules, isSpec, -1).map((spec) => ({
          lineOf: async (call) => await lineOf(spec, call),
          spec,
        }));
  const says = new Map(every.map((one) => [one.spec.id, one]));
  const reasons = new Set(Object.keys(held));
  const found = await Promise.all(
    [...says.values()].map(async (one) => {
      const id = one.spec.id.replace(/::describe$/u, "");
      const given = [...(calls[id] ?? []), ...madeFor(one.spec)];
      const lines = await Promise.all(given.map(one.lineOf));
      const shown = given.filter((_, at) => {
        const line = lines[at];
        return isActing(line) && line.length <= SHOWN;
      });
      const filled = new Set(
        shown.flatMap((call) => placesIn(call).map(({ at }) => at))
      );
      const tried = new Set<string>();
      const raw = await Promise.all(
        shown.map(async (call) => await rawIn(one, call, tried))
      );
      return {
        id,
        isTried: shown.length > 0,
        unfilled: [...fieldsOf(one.spec)].flatMap((field) =>
          filled.has(field) ? [] : [`${id}: ${field}`]
        ),
        problems: raw.flat().flatMap(({ at, what }) => {
          const key = `${id} ${at}`;
          reasons.delete(key);
          return held[key] === undefined ? [`${id}: ${at}, ${what}`] : [];
        }),
      };
    })
  );
  const known = new Set(found.map(({ id }) => id));
  return {
    problems: [
      ...new Set([
        ...found.flatMap(({ problems }) => problems),
        ...[...reasons].map((key) => `${key} is held for nothing`),
        ...Object.keys(calls)
          .filter((id) => !known.has(id))
          .map((id) => `${id} has a call, and no describe function here`),
        ...(known.size === 0 ? ["no describe function is exported there"] : []),
      ]),
    ].toSorted(),
    unfilled: found
      .flatMap(({ isTried, unfilled }) => (isTried ? unfilled : []))
      .toSorted(),
    untried: found
      .flatMap(({ id, isTried }) => (isTried ? [] : [id]))
      .toSorted(),
  };
};
