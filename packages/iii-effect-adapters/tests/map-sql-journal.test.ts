// SqlEventJournal on the `database` worker's SqlClient, against the node:sqlite stand-in: the
// journal's tables, its entries in order with their bytes, and a second client reading them.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import { EventJournal, SqlEventJournal } from "effect/eventlog";
import { SqlClient } from "effect/sql";

import * as Sql from "../src/sql-client.ts";
import { databaseInMemory } from "./support/database.ts";
import { testWorker } from "./support/test-worker.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array) => new TextDecoder().decode(data);

const journalOn = (
  database: ReturnType<typeof databaseInMemory>,
  options: Sql.Options = {}
) =>
  SqlEventJournal.layer().pipe(
    Layer.provideMerge(Sql.layer(options)),
    Layer.provideMerge(database.layer),
    Layer.provideMerge(testWorker())
  );

await test("SqlEventJournal writes entries whose ids and payloads read back as bytes, in order, from a second client", async () => {
  const database = databaseInMemory();
  const written = await Effect.runPromise(
    Effect.gen(function* write() {
      const journal = yield* EventJournal.EventJournal;
      const ids: string[] = [];
      for (const [event, key] of [
        ["Opened", "a"],
        ["Deposited", "a"],
        ["Opened", "b"],
      ] as const) {
        const entry = yield* journal.write({
          effect: (made) => Effect.succeed(made),
          event,
          payload: bytes(`${event}:${key}`),
          primaryKey: key,
        });
        ids.push(entry.idString);
      }
      yield* journal.writeMany({
        effect: () => Effect.void,
        entries: [
          {
            event: "Deposited",
            payload: bytes("Deposited:b"),
            primaryKey: "b",
          },
          { event: "Closed", payload: bytes("Closed:a"), primaryKey: "a" },
        ],
      });
      return ids;
    }).pipe(Effect.provide(journalOn(database)))
  );
  const read = await Effect.runPromise(
    Effect.gen(function* readBack() {
      const journal = yield* EventJournal.EventJournal;
      const entries = yield* journal.entries;
      const [oldest] = entries;
      if (oldest === undefined) {
        return yield* Effect.die(new Error("the journal is empty"));
      }
      const [first, missing] = yield* journal.entriesById([
        oldest.id,
        EventJournal.makeEntryIdUnsafe(),
      ]);
      return {
        entries: entries.map((entry) => ({
          event: entry.event,
          id: entry.idString,
          payload: text(entry.payload),
          primaryKey: entry.primaryKey,
        })),
        first: first?.event,
        missing,
      };
    }).pipe(Effect.provide(journalOn(database)))
  );
  assert.deepEqual(
    read.entries.map((entry) => entry.payload),
    ["Opened:a", "Deposited:a", "Opened:b", "Deposited:b", "Closed:a"]
  );
  assert.deepEqual(
    read.entries.slice(0, 3).map((entry) => entry.id),
    written
  );
  assert.equal(read.first, "Opened");
  assert.equal(read.missing, undefined);
  // The adapter sends bytes as base64 text; the declared BLOB columns decode them again.
  const [row] = database.main
    .prepare(
      "SELECT typeof(id) AS id, typeof(payload) AS payload FROM effect_event_journal LIMIT 1"
    )
    .all();
  assert.deepEqual({ ...row }, { id: "text", payload: "text" });
});

// A journal write inside an outer transaction, then the number of entries.
const writeInside = async (options: Sql.Options) =>
  await Effect.runPromise(
    Effect.gen(function* nested() {
      const sql = yield* SqlClient.SqlClient;
      const journal = yield* EventJournal.EventJournal;
      return yield* sql
        .withTransaction(
          journal.write({
            effect: () => Effect.void,
            event: "Opened",
            payload: bytes("x"),
            primaryKey: "a",
          })
        )
        .pipe(
          Effect.andThen(journal.entries.pipe(Effect.map((all) => all.length))),
          Effect.mapError((error) => error.message),
          Effect.result
        );
    }).pipe(Effect.provide(journalOn(databaseInMemory(), options)))
  );

await test('a journal write inside withTransaction needs nested: "join"', async () => {
  const refused = await writeInside({});
  assert.equal(refused._tag, "Failure");
  const joined = await writeInside({ nested: "join" });
  assert.equal(joined._tag === "Success" && joined.success, 1);
});
