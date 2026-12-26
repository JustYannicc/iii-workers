// The engine puts the calling connection's id into every payload that is an object, as
// `_caller_worker_id` (packages/iii-effect/src/test-caller-field.ts says where it does). A struct
// drops it. An input that keeps the fields it does not know, to refuse them by name, has to leave
// this one out, or it refuses every call. `pnpm check:worker` gives each such input a call it takes,
// made from its own JSON Schema, with and without the field.
//
// Where no call can be made that the input takes (a check of its own asks for more than the schema
// says), a refusal still fails when it names the field. What a check says before it looks at the
// fields hides that: such inputs are counted (`untried`), not failed.
//
// What it does not see: a handler that judges the raw payload itself (`CurrentInvocation`'s
// `payload`). Its tests do, since `testLayer` puts the field in as the engine does.
import { Option, Predicate, Result, Schema } from "effect";
import type { SchemaAST } from "effect";

import type { AnySpec } from "../packages/iii-effect/src/contract.ts";
import { jsonFormat } from "../packages/iii-effect/src/json-format.ts";

/** The field, by the engine's name for it. */
const FIELD = "_caller_worker_id";
/** An id as the engine's are. */
const CONNECTION = "7c1e0b52-93d4-4f0e-8a3b-6d2f1c9e4a70";

type Json = Schema.Json;
/** A JSON Schema, or a part of one. */
type Format = Schema.JsonObject;

const isFormat = Schema.is(Schema.JsonObject);
const formatOf = (value: Json | undefined): Format =>
  isFormat(value) ? value : {};
const isList = Schema.is(Schema.Array(Schema.Json));
const listOf = (value: Json | undefined): readonly Json[] =>
  isList(value) ? value : [];
const formatsIn = (value: Json | undefined) => listOf(value).filter(isFormat);

/** A schema and those it is joined with (`allOf`), which hold a value's bounds. */
const joined = (format: Format) => [format, ...formatsIn(format.allOf)];

/** Texts of the kinds inputs ask for: a text's pattern takes the first of them that fits. */
const TEXTS = [
  "group/project",
  "a",
  "example",
  "10001",
  "1",
  "PROJ-1",
  "2026-12-25",
  "2026-12-25T09:00:00Z",
  "2026-12-25T09:00:00.000Z",
  "2026-12-25T09:00:00",
  "2026-12-25T09:00",
  "09:00",
  "ada@example.com",
  "https://example.com/a",
  "example.com",
  "a/b",
  "/a",
  "A1",
  "en",
  "en_US",
  "Europe/Paris",
  "text/plain",
  "#aabbcc",
  "aGk=",
  "a".repeat(32),
  "0".repeat(40),
  "a".repeat(64),
  CONNECTION,
  "+41441234567",
];

const textFor = (format: Format): string => {
  const patterns = joined(format).flatMap(({ pattern }) =>
    Predicate.isString(pattern) ? [new RegExp(pattern, "u")] : []
  );
  const least = Math.max(
    1,
    ...joined(format).flatMap(({ minLength }) =>
      Predicate.isNumber(minLength) ? [minLength] : []
    )
  );
  return (
    TEXTS.find(
      (text) =>
        text.length >= least && patterns.every((pattern) => pattern.test(text))
    ) ?? "a".repeat(least)
  );
};

const numberFor = (format: Format): number => {
  const bounds = joined(format).flatMap(({ exclusiveMinimum, minimum }) => [
    ...(Predicate.isNumber(minimum) ? [minimum] : []),
    ...(Predicate.isNumber(exclusiveMinimum) ? [exclusiveMinimum + 1] : []),
  ]);
  return bounds.length === 0 ? 1 : Math.max(...bounds);
};

/** Which fields to give beside those a schema needs, by their name and how deep they stand. */
type Chosen = (name: string, depth: number) => boolean;

/** Where in a schema a value is made: the whole of it, for its references, and how deep. */
interface At {
  readonly chosen: Chosen;
  readonly depth: number;
  readonly whole: Format;
}
/** Deeper than any input here; a schema that refers to itself ends there. */
const DEEPEST = 8;

/** The schema a reference (`#/$defs/Name`) names. */
const referred = (whole: Format, ref: string): Format => {
  let at: Json | undefined = whole;
  for (const step of ref.replace(/^#\//u, "").split("/")) {
    at = formatOf(at)[step];
  }
  return formatOf(at);
};

/** The one schema that says what a value is, where another only leads to it. */
const leadsTo = (format: Format, whole: Format): Format | undefined => {
  if (Predicate.isString(format.$ref)) {
    return referred(whole, format.$ref);
  }
  if (format.properties !== undefined || format.type !== undefined) {
    return undefined;
  }
  return [format.anyOf, format.oneOf, format.allOf].flatMap(formatsIn).at(0);
};

const objectFor = (format: Format, { chosen, depth, whole }: At): Json => {
  const needed = new Set(listOf(format.required));
  return Object.fromEntries(
    Object.entries(formatOf(format.properties)).flatMap(([name, field]) =>
      needed.has(name) || chosen(name, depth)
        ? [
            [
              name,
              valueFor(formatOf(field), { chosen, depth: depth + 1, whole }),
            ],
          ]
        : []
    )
  );
};

const listFor = (format: Format, at: At): Json => {
  const [least = 1] = joined(format).flatMap(({ minItems }) =>
    Predicate.isNumber(minItems) ? [minItems] : []
  );
  const item = { ...at, depth: at.depth + 1 };
  return Array.from({ length: least }, () =>
    valueFor(formatOf(format.items), item)
  );
};

const KINDS: ReadonlyMap<string, (format: Format, at: At) => Json> = new Map([
  ["array", listFor],
  ["boolean", () => true],
  ["integer", numberFor],
  ["null", () => null],
  ["number", numberFor],
  ["string", textFor],
]);

/** A value a JSON Schema takes, as far as the schema says it. */
const valueFor = (format: Format, at: At): Json => {
  const [first = format.const] = listOf(format.enum);
  if (first !== undefined) {
    return first;
  }
  const next = leadsTo(format, at.whole);
  if (next !== undefined) {
    return at.depth < DEEPEST
      ? valueFor(next, { ...at, depth: at.depth + 1 })
      : null;
  }
  const make = Predicate.isString(format.type)
    ? KINDS.get(format.type)
    : undefined;
  return (make ?? objectFor)(format, at);
};

/** Calls to try: with what is needed, with one more field each, with every field, at every depth. */
const callsFor = (whole: Format): readonly Schema.JsonObject[] => {
  // A call's own fields stand at its top, wherever the schema leads to them.
  let format = whole;
  for (let step = 0; step < DEEPEST; step += 1) {
    format = leadsTo(format, whole) ?? format;
  }
  const choices: readonly Chosen[] = [
    () => false,
    ...Object.keys(formatOf(format.properties)).map(
      (name) => (other: string, depth: number) => depth === 0 && other === name
    ),
    (_name, depth) => depth === 0,
    () => true,
  ];
  return choices.flatMap((chosen) => {
    const made = objectFor(format, { chosen, depth: 0, whole });
    return isFormat(made) ? [made] : [];
  });
};

/** What a call is read into first, as it arrives: the last step of the input's own codec. */
const arrivesAs = (ast: SchemaAST.AST): SchemaAST.AST => {
  const last = ast.encoding?.at(-1);
  return last === undefined ? ast : arrivesAs(last.to);
};

/** Whether an input drops a field it does not know at once, as a struct does. */
const dropsOthers = (ast: SchemaAST.AST) => {
  const first = arrivesAs(ast);
  return (
    first._tag === "Objects" &&
    first.indexSignatures.length === 0 &&
    first.annotations?.parseOptions === undefined
  );
};

/** What an input says against a call: nothing when it takes it, or when it could not be asked. */
const saidOf = (
  spec: AnySpec,
  given: Schema.JsonObject
): Option.Option<string> => {
  try {
    const read = Schema.decodeUnknownResult(spec.json.input)(given);
    return Option.some(Result.isFailure(read) ? String(read.failure) : "");
  } catch {
    return Option.none();
  }
};

/** A call as the engine hands it on. */
const stamped = (given: Schema.JsonObject): Schema.JsonObject =>
  Object.fromEntries([...Object.entries(given), [FIELD, CONNECTION]]);

type Taking =
  | { readonly _tag: "taken" }
  | { readonly _tag: "untried" }
  | { readonly _tag: "refused"; readonly why: string };
const TAKEN: Taking = { _tag: "taken" };

/** How an input takes the engine's field; `untried` when no call was found that it takes. */
export const takingOf = (spec: AnySpec): Taking => {
  if (dropsOthers(spec.json.input.ast)) {
    return TAKEN;
  }
  const calls = callsFor(formatOf(jsonOf(spec)));
  const taken = calls.find((given) => Option.contains(saidOf(spec, given), ""));
  const why = (taken === undefined ? calls : [taken])
    .flatMap((given) => Option.toArray(saidOf(spec, stamped(given))))
    .find((said) => (taken === undefined ? said.includes(FIELD) : said !== ""));
  if (why !== undefined) {
    return { _tag: "refused", why };
  }
  return taken === undefined ? { _tag: "untried" } : TAKEN;
};

/** An input's JSON Schema, as the engine lists it. */
const jsonOf = (spec: AnySpec): Json =>
  Option.getOrElse(
    Schema.decodeUnknownOption(Schema.Json)(jsonFormat(spec.input)),
    (): Json => ({})
  );

/** What refuses the engine's field among a worker's functions, and how many could not be tried. */
export const engineFieldFindings = (specs: readonly AnySpec[]) => {
  const problems: string[] = [];
  let untried = 0;
  for (const spec of specs) {
    const taking = takingOf(spec);
    if (taking._tag === "untried") {
      untried += 1;
    }
    if (taking._tag === "refused") {
      problems.push(
        `${spec.id} refuses every call that comes through the engine, for the ${FIELD} the engine puts into its payload: ${taking.why.split("\n")[0] ?? ""}. Fix: leave out that one name, at the top of the call only, where the input looks for fields it does not take (name !== "${FIELD}")`
      );
    }
  }
  return { problems, untried };
};
