// A tools/list answer reduced to what a call must match: each tool's name, and of its schemas the
// names, types, what is required and the enums. No description, title or annotation is kept. A word
// of JSON Schema this does not know, or one that asks something of the caller (x-mcp-header), is
// refused instead of dropped, since a stand-in made without it would take what the server does not.
import * as Schema from "effect/Schema";

type Json = typeof Schema.Json.Type;
type Fields = Readonly<Record<string, Json>>;
const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Json));

/** What `tools/list` answers, as far as it is read. */
const Listed = Schema.Struct({
  result: Schema.Struct({
    nextCursor: Schema.optionalKey(Schema.Json),
    tools: Schema.NonEmptyArray(
      Schema.Struct({
        inputSchema: Schema.Json,
        name: Schema.String,
        outputSchema: Schema.optionalKey(Schema.Json),
      })
    ),
  }),
});
/** A server's answer to `tools/list`. */
export const readList = Schema.decodeUnknownSync(Listed);

/** Words that say nothing a call could break. */
const DROPPED = new Set([
  "$schema",
  "default",
  "deprecated",
  "description",
  "examples",
  "format",
  "readOnly",
  "title",
  "x-google-enum-descriptions",
  "x-google-identifier",
]);
const KEPT = new Set(["$ref", "enum", "required", "type"]);
/** Words whose value is a record of schemas, and those whose value is one. */
const RECORDS = new Set(["$defs", "properties"]);
const SCHEMAS = new Set(["additionalProperties", "items"]);

const sorted = (entries: readonly (readonly [string, Json])[]): Fields =>
  Object.fromEntries(entries.toSorted(([a], [b]) => (a < b ? -1 : 1)));

const reduced = (schema: Json, place: string): Json =>
  isRecord(schema)
    ? sorted(
        Object.entries(schema).flatMap(([word, value]) =>
          DROPPED.has(word)
            ? []
            : [[word, kept(word, value, `${place}/${word}`)] as const]
        )
      )
    : schema;

const kept = (word: string, value: Json, place: string): Json => {
  if (KEPT.has(word)) {
    return value;
  }
  if (SCHEMAS.has(word)) {
    return reduced(value, place);
  }
  if (RECORDS.has(word) && isRecord(value)) {
    return sorted(
      Object.entries(value).map(
        ([name, each]) => [name, reduced(each, `${place}/${name}`)] as const
      )
    );
  }
  throw new Error(
    `${place}: a word of JSON Schema this snapshot does not know. Fix: teach scripts/tool-schemas-reduce.ts and connect/testing's check what it asks`
  );
};

/** The snapshot of one server: what `tools/list` answered, reduced and in the order of names. */
export const snapshotOf = (url: string, { result }: typeof Listed.Type) => {
  if (result.nextCursor !== undefined) {
    throw new Error(
      `${url} answers its list in pages, which this does not read`
    );
  }
  return {
    tools: sorted(
      result.tools.map(({ inputSchema, name, outputSchema }) => {
        const input = reduced(inputSchema, `${name}/input`);
        return [
          name,
          outputSchema === undefined
            ? { input }
            : { input, output: reduced(outputSchema, `${name}/output`) },
        ] as const;
      })
    ),
    url,
  };
};

/** Where two snapshots differ, as places: what a person reads before taking the new one. */
export const differences = (
  before: Json,
  live: Json,
  place = ""
): readonly string[] => {
  if (!isRecord(before) || !isRecord(live)) {
    return JSON.stringify(before) === JSON.stringify(live)
      ? []
      : [`${place}: changed`];
  }
  const names = new Set([...Object.keys(before), ...Object.keys(live)]);
  return [...names]
    .toSorted((a, b) => a.localeCompare(b))
    .flatMap((name) => {
      const at = `${place}/${name}`;
      const [old, now] = [before[name], live[name]];
      if (now === undefined) {
        return [`${at}: gone`];
      }
      return old === undefined ? [`${at}: new`] : differences(old, now, at);
    });
};

/** Date the comparison by the published lists used for the worker table. */
export const differenceReport = (readOn: string, stale: readonly string[]) =>
  stale.length === 0
    ? ""
    : `Google tool table based on lists read on ${readOn}.\n${stale.join("\n")}\n`;
