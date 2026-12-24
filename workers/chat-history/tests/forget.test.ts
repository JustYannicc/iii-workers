import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  forget,
  forgetAll,
  importConversations,
  ingestAdd,
  ingestBegin,
  list,
  search,
  status,
} from "../src/contracts.ts";
import {
  chats,
  dataDir,
  duringDelete,
  failure,
  listing,
  offer,
  run,
  SOURCE,
  value,
} from "./support.ts";

/**
 * Words only the sourdough conversation holds, as the tables keep them (the title as written)
 * and as the full-text index keeps them (lower case).
 */
const ONLY_IN_SOURDOUGH = [
  "acetone",
  "sourdough",
  "Sourdough",
  "flour",
  "feeding",
  "polish",
];

/** The index's files as bytes: the database, and its log and shared memory when they exist. */
const onDisk = (folder: string) =>
  ["index.sqlite", "index.sqlite-wal", "index.sqlite-shm"]
    .map((name) => path.join(folder, name))
    .filter((file) => existsSync(file))
    .map((file) => readFileSync(file).toString("latin1"))
    .join("\n");

/** Every row of every table, full-text index tables included, as text. */
const everyRow = (folder: string) => {
  const db = new DatabaseSync(path.join(folder, "index.sqlite"), {
    readOnly: true,
  });
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => String(row.name));
    return tables
      .map((table) =>
        JSON.stringify(db.prepare(`SELECT * FROM "${table}"`).all())
      )
      .join("\n");
  } finally {
    db.close();
  }
};

test("forget removes one conversation from the index and leaves none of its words on disk", async () => {
  const folder = dataDir();
  offer(chats());
  const { before, after, left, found } = await value(
    Effect.gen(function* forgetOne() {
      yield* call(importConversations, { source: SOURCE });
      // Read while the index is open: closing it would checkpoint the log and hide a leak.
      const seenBefore = onDisk(folder);
      const done = yield* call(forget, { conversationId: "conv-sourdough" });
      // The stand-in stores one export, which still holds it: the answer says so.
      assert.deepEqual(done, { exports: 1, forgotten: 1 });
      return {
        after: { bytes: onDisk(folder), rows: everyRow(folder) },
        before: seenBefore,
        found: yield* call(search, { mode: "words", query: "acetone" }),
        left: yield* call(list, {}),
      };
    }),
    { folder }
  );
  assert.ok(before.includes("acetone"), "the fixture is on disk first");
  assert.equal(left.total, 2);
  assert.equal(found.hits.length, 0);
  for (const word of ONLY_IN_SOURDOUGH) {
    assert.equal(
      after.rows.includes(word),
      false,
      `a table still holds ${word}`
    );
    assert.equal(
      after.bytes.includes(word),
      false,
      `the files still hold ${word}`
    );
  }
  // The others are untouched.
  assert.ok(after.bytes.includes("chewing"));
  const missing = await failure(
    call(forget, { conversationId: "conv-sourdough" }),
    {
      folder,
    }
  );
  assert.equal(missing._tag, "NotFound");
});

test("forget and status say so when nobody can tell which exports are stored", async () => {
  const folder = dataDir();
  offer(chats());
  await value(call(importConversations, { source: SOURCE }), { folder });
  const done = await value(call(forget, { conversationId: "conv-taxes" }), {
    folder,
    withoutSource: true,
  });
  assert.deepEqual(done, { exports: null, forgotten: 1 });
  // The source runs, but its storage does not answer.
  listing(false);
  const { forgotten, sources } = await value(
    Effect.gen(function* unlisted() {
      return {
        forgotten: yield* call(forget, { conversationId: "conv-puppy" }),
        ...(yield* call(status, {})),
      };
    }),
    { folder }
  );
  listing(true);
  assert.equal(forgotten.exports, null);
  assert.equal(sources[0]?.running?.exports, null);
});

test("forget-all empties the index, its import records and the source's exports, off the disk", async () => {
  const folder = dataDir();
  offer(chats());
  const { now, done, bytes, rows } = await value(
    Effect.gen(function* everything() {
      yield* call(importConversations, { source: SOURCE });
      const cleared = yield* call(forgetAll, {});
      return {
        bytes: onDisk(folder),
        done: cleared,
        now: yield* call(status, {}),
        rows: everyRow(folder),
      };
    }),
    { folder }
  );
  assert.deepEqual(done, { conversations: 3, exports: 2, notReached: [] });
  const row = now.sources.find((entry) => entry.source === SOURCE);
  assert.equal(row?.conversations ?? 0, 0);
  assert.equal(row?.lastImport ?? null, null);
  assert.equal(now.meaning.passages, 0);
  for (const word of ["acetone", "sourdough", "invoice", "sofa", "chewing"]) {
    assert.equal(rows.includes(word), false, `a table still holds ${word}`);
    assert.equal(bytes.includes(word), false, `the files still hold ${word}`);
  }
});

test("forget-all stops an import still running: its next batch adds nothing back", async () => {
  const folder = dataDir();
  const [sourdough, taxes] = chats();
  assert.ok(sourdough !== undefined && taxes !== undefined);
  const { late, total } = await value(
    Effect.gen(function* racing() {
      const open = yield* call(ingestBegin, {
        file: "x.zip",
        source: SOURCE,
        startedAt: Date.now(),
      });
      yield* call(ingestAdd, {
        conversations: [sourdough],
        importId: open.importId,
      });
      yield* call(forgetAll, {});
      const refused = yield* Effect.flip(
        call(ingestAdd, { conversations: [taxes], importId: open.importId })
      );
      return { late: refused, total: (yield* call(list, {})).total };
    }),
    { folder }
  );
  assert.equal(late._tag, "ImportGone");
  assert.equal(total, 0);
});

test("forget-all closes an import that opens while the exports are deleted", async () => {
  const folder = dataDir();
  offer(chats());
  const total = await value(
    Effect.gen(function* racing() {
      yield* call(importConversations, { source: SOURCE });
      duringDelete(
        Effect.gen(function* opensLate() {
          const { importId } = yield* call(ingestBegin, {
            file: "late.zip",
            source: SOURCE,
            startedAt: Date.now(),
            uploadedAt: Date.now(),
          });
          yield* call(ingestAdd, { conversations: chats(), importId });
        }).pipe(Effect.ignore)
      );
      yield* call(forgetAll, {});
      const left = yield* call(list, {});
      return left.total;
    }),
    { folder }
  );
  assert.equal(total, 0);
});

/** Opens an import that started then. */
const opensLate = (started: number, source: string = SOURCE) =>
  call(ingestBegin, { file: "x.zip", source, startedAt: started });

test.for([
  { what: "every source", which: {} },
  { what: "its source", which: { source: SOURCE } },
])(
  "an import that started before forget-all of $what opens nothing, although its export is still there",
  async ({ which }) => {
    const folder = dataDir();
    const startedAt = Date.now();
    // The source does not run, so it deletes nothing.
    const done = await value(call(forgetAll, which), {
      folder,
      withoutSource: true,
    });
    assert.equal(done.notReached.length, "source" in which ? 1 : 0);
    // Whatever restarted since: each run is a new worker on the same index.
    const late = await failure(opensLate(startedAt), { folder });
    assert.equal(late._tag, "ImportGone");
    assert.match(late.message, /forget-all emptied the index/u);
    // One that starts afterwards is an import as any other.
    await value(opensLate(Date.now() + 1), { folder });
    // Another source's goes on when only this one was emptied.
    const other = await run(opensLate(startedAt, "other"), { folder });
    assert.equal(other.result._tag, "source" in which ? "Success" : "Failure");
  }
);

test("forget-all names a source it could not reach: its exports are still there", async () => {
  const folder = dataDir();
  offer(chats());
  await value(call(importConversations, { source: SOURCE }), { folder });
  const done = await value(call(forgetAll, {}), {
    folder,
    withoutSource: true,
  });
  assert.equal(done.conversations, 3);
  assert.equal(done.exports, 0);
  assert.deepEqual(done.notReached, [
    { reason: "the source is not running", source: SOURCE },
  ]);
});
