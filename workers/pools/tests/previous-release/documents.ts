// Stored documents, generated from the writer's own schema, so a field is covered the day it is
// added, whoever remembers this test. Both releases have to read the same from each one: a
// release that drops a field it does not know would decide without it, and nothing would fail.
import assert from "node:assert/strict";

import { Arbitrary, Effect, Schema, SchemaAST } from "effect";

import { baseline } from "./baseline.ts";
import type { Database } from "./database.ts";
import { current } from "./release.ts";
import type { Release } from "./release.ts";

const strict = { onExcessProperty: "error" } as const;
const lenient = { onExcessProperty: "ignore" } as const;

interface Stored {
  readonly name: string;
  /** The schema a release writes by. */
  readonly schema: (release: Release) => Schema.Codec<Schema.Json, Schema.Json>;
  /** What that release's reader does with a field it does not know. */
  readonly unknownFields: typeof strict | typeof lenient;
  /** The release's own reader, where it does more than decode by the schema. */
  readonly read?: (
    release: Release,
    stored: string
  ) => Effect.Effect<Schema.Json, unknown>;
  /** Every one of them a pool holds, as text. A declaration is the operator's file. */
  readonly held?: string;
}
export const documents: readonly Stored[] = [
  {
    name: "route state",
    // Releases up to 8fe0079860 do not export theirs.
    schema: () => current.routeState.StateSchema,
    unknownFields: lenient,
    read: ({ routeState }, stored) => routeState.decode(stored),
    held: `SELECT body AS text FROM gateway_route_state`,
  },
  {
    name: "access directory",
    schema: ({ access }) => access.stored,
    unknownFields: lenient,
    held: `SELECT document AS text FROM pool_access.access_directory`,
  },
  {
    name: "watch reading",
    schema: ({ watchContracts }) => watchContracts.RecordedMinute,
    unknownFields: strict,
  },
  {
    name: "watch policy",
    schema: ({ watchPolicy }) => watchPolicy.Policy,
    unknownFields: lenient,
    held: `SELECT policy::jsonb->>'json' AS text FROM pool_watch.watch_policy`,
  },
  {
    name: "watch notice",
    schema: ({ notice }) => notice.Notice,
    unknownFields: strict,
    held: `SELECT payload AS text FROM pool_watch.watch_outbox WHERE kind <> 'digest'`,
  },
  {
    name: "watch digest",
    schema: ({ notice }) => notice.Digest,
    unknownFields: strict,
    held: `SELECT payload AS text FROM pool_watch.watch_outbox WHERE kind = 'digest'`,
  },
  {
    name: "ledger delivery",
    schema: ({ ledgerContracts }) => ledgerContracts.Delivery,
    unknownFields: strict,
    held: `SELECT jsonb_build_object('turn', turn)::text AS text FROM ledger_attempts UNION ALL SELECT jsonb_build_object('turn', turn)::text FROM gateway_outbox WHERE turn->>'kind' IS DISTINCT FROM 'tool_week'`,
  },
  {
    name: "ledger seal",
    schema: ({ ledgerContracts }) => ledgerContracts.Seal,
    unknownFields: strict,
    held: `SELECT certificate::text AS text FROM ledger_intervals`,
  },
  {
    name: "tool week",
    schema: ({ toolReport }) => toolReport.ToolWeekSchema,
    unknownFields: strict,
    held: `SELECT payload AS text FROM ledger_tool_weeks`,
  },
  {
    name: "account declaration",
    // Without the check of its period, which hardly any sample would pass.
    schema: ({ expectations }) =>
      Schema.Struct(expectations.operatorInventory.fields),
    unknownFields: strict,
  },
];

const isList = Schema.is(Schema.Array(Schema.Json));
const isRecord = Schema.is(Schema.JsonObject);

// Leaves out what this release reads but does not write yet.
const without = (value: Schema.Json, path: readonly string[]): Schema.Json => {
  const [key, ...rest] = path;
  if (key === undefined) {
    return value;
  }
  if (isList(value)) {
    return key === "*" ? value.map((entry) => without(entry, rest)) : value;
  }
  if (!isRecord(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).flatMap(([name, entry]) => {
      if (name !== key) {
        return [[name, entry]];
      }
      return rest.length === 0 ? [] : [[name, without(entry, rest)]];
    })
  );
};

// Every field of a schema, by the path `without` takes. None of the documents nests in itself.
const fieldsOf = (ast: SchemaAST.AST, at = ""): readonly string[] => {
  if (SchemaAST.isObjects(ast)) {
    return ast.propertySignatures.flatMap(({ name, type }) => {
      const path = `${at}${String(name)}`;
      return [path, ...fieldsOf(type, `${path}.`)];
    });
  }
  if (SchemaAST.isArrays(ast)) {
    return [...ast.elements, ...ast.rest].flatMap((entry) =>
      fieldsOf(entry, `${at}*.`)
    );
  }
  return SchemaAST.isUnion(ast)
    ? ast.types.flatMap((type) => fieldsOf(type, at))
    : [];
};
const fieldsIn = (value: Schema.Json, at = ""): readonly string[] => {
  if (isList(value)) {
    return value.flatMap((entry) => fieldsIn(entry, `${at}*.`));
  }
  return isRecord(value)
    ? Object.entries(value).flatMap(([name, entry]) => [
        `${at}${name}`,
        ...fieldsIn(entry, `${at}${name}.`),
      ])
    : [];
};

/** Whether a document holds a field, or that value in it. */
const holds = (
  document: Schema.Json,
  path: readonly string[],
  value?: Schema.Json
): boolean => {
  const [key, ...rest] = path;
  if (key === undefined) {
    return value === undefined || document === value;
  }
  if (isList(document)) {
    return key === "*" && document.some((entry) => holds(entry, rest, value));
  }
  const entry = isRecord(document) ? document[key] : undefined;
  return entry !== undefined && holds(entry, rest, value);
};

const parse = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));
const rowsOf = async (db: Database, { name, held }: Stored) => {
  // Kept packed, so read as this release reads them.
  if (name === "watch reading") {
    const readings = await db.as(
      "pool_watch",
      current.collector.readings(0, db.now())
    );
    return readings.map((reading) => JSON.stringify(reading));
  }
  if (held === undefined) {
    return [];
  }
  const rows = await db.query<{ text: string }>(held);
  return rows.map(({ text }) => text);
};

/** What `readNotWritten` says this release never writes is in no row it left. */
export const nothingUnannounced = async (db: Database) => {
  const check = async (entry: (typeof baseline.readNotWritten)[number]) => {
    const document = documents.find(({ name }) => name === entry.document);
    assert.ok(
      document,
      `previous-release.json names no document: ${entry.document}`
    );
    assert.ok(
      fieldsOf(document.schema(current).ast).includes(entry.path),
      `previous-release.json names no field of a ${entry.document}: ${entry.path}`
    );
    const rows = await rowsOf(db, document);
    assert.ok(
      !rows.some((row) =>
        holds(parse(row), entry.path.split("."), entry.value)
      ),
      `This release wrote ${entry.path} in a ${entry.document}, which previous-release.json says it only reads`
    );
  };
  // One session serves every login, so one at a time.
  await Effect.runPromise(
    Effect.forEach(
      baseline.readNotWritten,
      (entry) =>
        Effect.promise(async () => {
          await check(entry);
        }),
      { concurrency: 1, discard: true }
    )
  );
};

const samples = 100;
export const readAlike = async (
  { name, schema, unknownFields, read: reader }: Stored,
  writes: Release,
  reads: Release
) => {
  const unwritten = baseline.readNotWritten.filter(
    ({ document }) => document === name
  );
  const values = await Effect.runPromise(
    Arbitrary.sampleEffect(Arbitrary.schema(schema(writes)), {
      count: samples,
      seed: 110,
      // Below this, a large object goes without its optional fields.
      size: 30,
      // Quarters are rare among whole numbers.
      maxDiscards: 100 * samples,
    })
  );
  const seen = new Set(values.flatMap((value) => fieldsIn(value)));
  assert.deepEqual(
    fieldsOf(schema(writes).ast).filter((path) => !seen.has(path)),
    [],
    `No sample of the ${name} has these fields, so nothing was checked for them`
  );
  const usable = values.filter(
    (value) =>
      !unwritten.some(
        ({ path, value: only }) =>
          only !== undefined && holds(value, path.split("."), only)
      )
  );
  assert.ok(usable.length > samples / 10);
  for (const value of usable) {
    let written = value;
    for (const { path, value: only } of unwritten) {
      if (only === undefined) {
        written = without(written, path.split("."));
      }
    }
    const stored = JSON.stringify(written);
    const shown = stored.slice(0, 1000).toWellFormed();
    const read = (release: Release) =>
      reader
        ? Effect.runSync(reader(release, stored))
        : Schema.decodeUnknownSync(Schema.fromJsonString(schema(release)))(
            stored,
            unknownFields
          );
    const expected = read(writes);
    let found: Schema.Json;
    try {
      found = read(reads);
    } catch (error) {
      throw new Error(`The other release refuses this ${name}: ${shown}`, {
        cause: error,
      });
    }
    assert.deepEqual(
      found,
      expected,
      `The other release reads this ${name} differently: ${shown}`
    );
  }
};
