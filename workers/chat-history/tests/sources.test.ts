import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  importConversations,
  ingestAdd,
  ingestBegin,
  ingestFinish,
  list,
  search,
  status,
} from "../src/contracts.ts";
import {
  chats,
  dataDir,
  failure,
  lanterns,
  offer,
  raised,
  refuseNext,
  run,
  SOURCE,
  value,
} from "./support.ts";

test("an import goes through the source; a second changes only what changed", async () => {
  const folder = dataDir();
  offer(chats());
  const first = await value(call(importConversations, { source: SOURCE }), {
    folder,
  });
  assert.deepEqual(first.conversations, {
    added: 3,
    changed: 0,
    kept: 0,
    notRemoved: 0,
    removed: 0,
    repeated: 0,
    unchanged: 0,
  });
  assert.equal(first.messages, 8);
  assert.equal(first.source, SOURCE);
  assert.equal(first.file, "export-1.zip");
  const [sourdough, , puppy] = chats();
  assert.ok(sourdough !== undefined && puppy !== undefined);
  offer(
    [{ ...sourdough, title: "Sourdough, part two" }, puppy],
    "export-2.zip"
  );
  const again = await value(call(importConversations, { source: SOURCE }), {
    folder,
  });
  assert.deepEqual(again.conversations, {
    added: 0,
    changed: 1,
    kept: 0,
    notRemoved: 0,
    removed: 1,
    repeated: 0,
    unchanged: 1,
  });
  offer([puppy], "export-3.zip");
  const kept = await value(
    call(importConversations, { keepMissing: true, source: SOURCE }),
    { folder }
  );
  assert.deepEqual(
    [kept.conversations.removed, kept.conversations.notRemoved],
    [0, 1]
  );
});

test("a source that is not running is NoSource; its own failure passes through typed", async () => {
  const folder = dataDir();
  const none = await failure(call(importConversations, {}), {
    folder,
    withoutSource: true,
  });
  assert.equal(none._tag, "NoSource");
  refuseNext("the bucket holds no export");
  const refused = await failure(call(importConversations, { source: SOURCE }), {
    folder,
  });
  assert.equal(refused._tag, "ImportFailed");
  assert.match(refused.message, /holds no export/u);
});

test("an import raises on-conversations-changed with ids, and an unchanged one raises nothing", async () => {
  const folder = dataDir();
  offer(chats());
  raised.length = 0;
  const { dispatched, events } = await run(
    Effect.gen(function* twice() {
      yield* call(importConversations, { source: SOURCE });
      yield* call(importConversations, { source: SOURCE });
    }),
    { folder }
  );
  const wide = events.filter(
    (event) => event.action === "chat-history::on-conversations-changed"
  );
  assert.equal(wide.length, 1);
  assert.deepEqual(wide[0]?.changed, {
    added: 3,
    changed: 0,
    removed: 0,
    source: SOURCE,
  });
  assert.equal(raised.length, 1);
  assert.deepEqual(dispatched, ["remote"]);
  assert.deepEqual(raised[0], {
    added: 3,
    changed: 0,
    conversationIds: ["conv-sourdough", "conv-taxes", "conv-puppy"],
    file: "export-1.zip",
    removed: 0,
    source: SOURCE,
  });
});

/** An import while every raise of on-conversations-changed fails with `code`. */
const importWhileRaiseFails = async (code: string) => {
  offer(chats());
  const { dispatched, result } = await run(
    call(importConversations, { source: SOURCE }),
    { raiseFails: code }
  );
  assert.ok(
    result._tag === "Success",
    `the import failed: ${JSON.stringify(result)}`
  );
  assert.deepEqual(result.success.conversations, {
    added: 3,
    changed: 0,
    kept: 0,
    notRemoved: 0,
    removed: 0,
    repeated: 0,
    unchanged: 0,
  });
  assert.deepEqual(dispatched, ["remote"]);
};

test("an import whose raise times out still succeeds", async () => {
  await importWhileRaiseFails("TIMEOUT");
});

test("an import whose raise the engine refuses still succeeds", async () => {
  await importWhileRaiseFails("FORBIDDEN");
});

test("status names each source, what it says of itself, and what the index holds", async () => {
  const folder = dataDir();
  offer(chats());
  const now = await value(
    Effect.andThen(
      call(importConversations, { source: SOURCE }),
      call(status, {})
    ),
    { folder }
  );
  const row = now.sources.find((entry) => entry.source === SOURCE);
  assert.ok(row !== undefined);
  assert.equal(row.conversations, 3);
  assert.equal(row.messages, 8);
  assert.equal(row.lastImport?.file, "export-1.zip");
  assert.deepEqual(row.lastImport.notKept, {
    files: 0,
    otherVersions: 0,
    toolTexts: 0,
  });
  assert.equal(row.lastImport.skipped, 0);
  assert.equal(row.newest, "2026-09-20T07:30:05.000Z");
  assert.equal(row.running?.route, "export");
  assert.deepEqual(
    row.running?.exports?.map(({ name }) => name),
    ["export-1.zip"]
  );
  const stopped = await value(call(status, {}), {
    folder,
    withoutSource: true,
  });
  assert.equal(stopped.sources[0]?.running, null);
  assert.equal(stopped.sources[0]?.conversations, 3);
});

test("a batch for an import the index does not know is ImportGone", async () => {
  const gone = await failure(
    call(ingestAdd, { conversations: chats(), importId: "no-such-import" })
  );
  assert.equal(gone._tag, "ImportGone");
});

test("an older import still open when a newer one begins is replaced: it can no longer remove anything", async () => {
  const folder = dataDir();
  const [sourdough, taxes, puppy] = chats();
  assert.ok(
    sourdough !== undefined && taxes !== undefined && puppy !== undefined
  );
  const { result } = await run(
    Effect.gen(function* overlap() {
      const older = yield* call(ingestBegin, {
        file: "old.zip",
        source: SOURCE,
        startedAt: Date.now(),
        uploadedAt: 1999,
      });
      yield* call(ingestAdd, {
        conversations: [sourdough],
        importId: older.importId,
      });
      const newer = yield* call(ingestBegin, {
        file: "new.zip",
        source: SOURCE,
        startedAt: Date.now(),
        uploadedAt: 2000,
      });
      yield* call(ingestAdd, {
        conversations: [sourdough, taxes, puppy],
        importId: newer.importId,
      });
      yield* call(ingestFinish, {
        importId: newer.importId,
        keepMissing: false,
        skipped: 0,
      });
      const late = yield* Effect.flip(
        call(ingestFinish, {
          importId: older.importId,
          keepMissing: false,
          skipped: 0,
        })
      );
      const now = yield* call(list, {});
      return { late, now };
    }),
    { folder }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.late._tag, "ImportGone");
  assert.equal(result.success.now.total, 3);
});

test("the same conversation twice in one batch counts once, the first copy kept", async () => {
  const folder = dataDir();
  const [sourdough] = chats();
  assert.ok(sourdough !== undefined);
  offer([sourdough, { ...sourdough, title: "A second copy" }]);
  const done = await value(call(importConversations, { source: SOURCE }), {
    folder,
  });
  assert.deepEqual(done.conversations, {
    added: 1,
    changed: 0,
    kept: 0,
    notRemoved: 0,
    removed: 0,
    repeated: 1,
    unchanged: 0,
  });
  const found = await value(call(search, { mode: "words", query: "copy" }), {
    folder,
  });
  assert.equal(found.hits.length, 0);
});

test("an export uploaded before the one last imported is refused, and nothing in the index changes", async () => {
  const folder = dataDir();
  const [sourdough, taxes, puppy] = chats();
  assert.ok(
    sourdough !== undefined && taxes !== undefined && puppy !== undefined
  );
  offer([{ ...sourdough, title: "Rescued" }, taxes, puppy], "new.zip", 5000);
  await value(call(importConversations, { source: SOURCE }), { folder });
  const before = await value(call(list, {}), { folder });
  offer([sourdough], "old.zip", 4999);
  const refused = await failure(call(importConversations, { source: SOURCE }), {
    folder,
  });
  assert.equal(refused._tag, "OlderExport");
  assert.match(refused.message, /old\.zip was uploaded before/u);
  assert.match(refused.message, /uploading it again/u);
  assert.deepEqual(await value(call(list, {}), { folder }), before);
  // The one last imported may be read again, and a newer one is taken.
  offer([taxes, puppy], "new.zip", 5000);
  const again = await value(call(importConversations, { source: SOURCE }), {
    folder,
  });
  assert.equal(again.conversations.removed, 1);
  offer([puppy], "newer.zip", 5001);
  const newer = await value(call(importConversations, { source: SOURCE }), {
    folder,
  });
  assert.equal(newer.conversations.removed, 1);
});

/** Opens an import of an export uploaded at that time. */
const begins = (file: string, uploadedAt: number | null) =>
  call(ingestBegin, {
    file,
    source: SOURCE,
    startedAt: Date.now(),
    uploadedAt,
  });

test("an older export that opens after a newer one went in is refused, whoever hands it over", async () => {
  const folder = dataDir();
  const [sourdough, taxes, puppy] = chats();
  assert.ok(
    sourdough !== undefined && taxes !== undefined && puppy !== undefined
  );
  offer([taxes, puppy], "new.zip", 2000);
  await value(call(importConversations, { source: SOURCE }), { folder });
  const before = await value(call(list, {}), { folder });
  const older = await failure(begins("old.zip", 1999), { folder });
  assert.equal(older._tag, "OlderExport");
  // One whose upload time nobody knows may be older too.
  const undated = await failure(begins("undated.zip", null), { folder });
  assert.equal(undated._tag, "OlderExport");
  assert.deepEqual(await value(call(list, {}), { folder }), before);
  // The same upload again, and a newer one, open.
  await value(begins("new.zip", 2000), { folder });
  await value(begins("newer.zip", 2001), { folder });
});

test("an older export that opens while a newer one is going in is refused, and the newer one goes on", async () => {
  const folder = dataDir();
  const [sourdough, taxes] = chats();
  assert.ok(sourdough !== undefined && taxes !== undefined);
  const { refused, total } = await value(
    Effect.gen(function* overlap() {
      const newer = yield* begins("new.zip", 2000);
      yield* call(ingestAdd, {
        conversations: [sourdough],
        importId: newer.importId,
      });
      const late = yield* Effect.flip(begins("old.zip", 1999));
      yield* call(ingestAdd, {
        conversations: [taxes],
        importId: newer.importId,
      });
      yield* call(ingestFinish, {
        importId: newer.importId,
        keepMissing: false,
        skipped: 0,
      });
      return { refused: late._tag, ...(yield* call(list, {})) };
    }),
    { folder }
  );
  assert.equal(refused, "OlderExport");
  assert.equal(total, 2);
});

test("an import of which something could not be read removes nothing, whatever the source asks", async () => {
  const folder = dataDir();
  offer(chats());
  await value(call(importConversations, { source: SOURCE }), { folder });
  const done = await value(
    Effect.gen(function* half() {
      const { importId } = yield* begins("half.zip", Date.now());
      return yield* call(ingestFinish, {
        importId,
        keepMissing: false,
        skipped: 1,
      });
    }),
    { folder }
  );
  // Nobody claims that nothing is missing.
  assert.deepEqual(
    [done.conversations.removed, done.conversations.notRemoved],
    [0, 3]
  );
});

test("an export older than what the index holds removes nothing, although it was uploaded last", async () => {
  const folder = dataDir();
  const old = lanterns(40);
  const newer = chats();
  offer([...old, ...newer], "december.zip", 1000);
  await value(call(importConversations, { source: SOURCE }), { folder });
  offer(old, "november.zip", 2000);
  const { conversations } = await value(
    call(importConversations, { source: SOURCE }),
    { folder }
  );
  assert.deepEqual(
    [conversations.removed, conversations.notRemoved],
    [0, newer.length]
  );
  const { total } = await value(call(list, {}), { folder });
  assert.equal(total, 43);
});

test("an older export that cuts a newer one off takes nothing of it away", async () => {
  const folder = dataDir();
  const old = lanterns(20);
  const [sourdough] = chats();
  assert.ok(sourdough !== undefined);
  const { done, late, total } = await value(
    Effect.gen(function* overtaken() {
      const december = yield* begins("december.zip", 1000);
      yield* call(ingestAdd, {
        conversations: [sourdough],
        importId: december.importId,
      });
      // Uploaded a second later, so it counts as the newer one.
      const november = yield* begins("november.zip", 2000);
      yield* call(ingestAdd, {
        conversations: old,
        importId: november.importId,
      });
      return {
        done: yield* call(ingestFinish, {
          importId: november.importId,
          keepMissing: false,
          skipped: 0,
        }),
        late: yield* Effect.flip(
          call(ingestAdd, { conversations: [], importId: december.importId })
        ),
        ...(yield* call(list, {})),
      };
    }),
    { folder }
  );
  assert.equal(late._tag, "ImportGone");
  assert.equal(done.conversations.notRemoved, 1);
  assert.equal(total, 21);
});

test("an export that lacks more than a small part of the index removes nothing, and the status says so", async () => {
  const folder = dataDir();
  const all = lanterns(30);
  offer(all, "all.zip", 1000);
  await value(call(importConversations, { source: SOURCE }), { folder });
  const lastImport = async () => {
    const { sources } = await value(call(status, {}), { folder });
    return sources.find((entry) => entry.source === SOURCE)?.lastImport;
  };
  // Four of thirty are more than a tenth: none goes, and the new one is in.
  const [extra] = chats();
  assert.ok(extra !== undefined);
  offer([...all.slice(4), extra], "fewer.zip", 2000);
  const held = await value(call(importConversations, { source: SOURCE }), {
    folder,
  });
  assert.deepEqual(
    [held.conversations.removed, held.conversations.notRemoved],
    [0, 4]
  );
  const last = await lastImport();
  assert.equal(last?.notRemoved, 4);
  const { total } = await value(call(list, {}), { folder });
  assert.equal(total, 31);
  // The person raises the setting and has the same export read again.
  const letGo = await value(call(importConversations, { source: SOURCE }), {
    folder,
    removeAtMostPercent: 20,
  });
  assert.deepEqual(
    [letGo.conversations.removed, letGo.conversations.notRemoved],
    [4, 0]
  );
  // A tenth goes by itself.
  offer([...all.slice(6), extra], "later.zip", 3000);
  const small = await value(call(importConversations, { source: SOURCE }), {
    folder,
  });
  assert.equal(small.conversations.removed, 2);
});

test("a copy with fewer messages stays out, and the answer and the status count it", async () => {
  const folder = dataDir();
  offer(chats(), "good.zip", 1000);
  await value(call(importConversations, { source: SOURCE }), { folder });
  const [sourdough, ...others] = chats();
  assert.ok(sourdough !== undefined);
  offer(
    [{ ...sourdough, messages: sourdough.messages.slice(-1) }, ...others],
    "worse.zip",
    2000
  );
  const { read, result, sources } = await value(
    Effect.gen(function* worse() {
      return {
        result: yield* call(importConversations, { source: SOURCE }),
        read: yield* call(list, {}),
        ...(yield* call(status, {})),
      };
    }),
    { folder }
  );
  assert.equal(result.conversations.kept, 1);
  assert.equal(result.conversations.changed, 0);
  assert.equal(sources[0]?.lastImport?.kept, 1);
  assert.equal(
    read.conversations.find(
      ({ conversationId }) => conversationId === sourdough.id
    )?.messages,
    4
  );
});

test("an older export stays out after a restart in the middle of a newer one", async () => {
  const folder = dataDir();
  const [sourdough] = chats();
  assert.ok(sourdough !== undefined);
  await value(
    Effect.gen(function* half() {
      const { importId } = yield* begins("new.zip", 2000);
      yield* call(ingestAdd, { conversations: [sourdough], importId });
    }),
    { folder }
  );
  // A new worker on the same index: the open import is gone, what it began is not.
  const older = await failure(begins("old.zip", 1999), { folder });
  assert.equal(older._tag, "OlderExport");
  await value(begins("new.zip", 2000), { folder });
});

test("one upload dated years ahead does not keep the later ones out", async () => {
  const folder = dataDir();
  const ahead = Date.now() + 5 * 365 * 24 * 60 * 60 * 1000;
  offer(chats(), "ahead.zip", ahead);
  await value(call(importConversations, { source: SOURCE }), { folder });
  // An export of today, seen a moment later, and one from before that import.
  offer(chats(), "today.zip", Date.now() + 1000);
  await value(call(importConversations, { source: SOURCE }), { folder });
  offer(chats(), "old.zip", 1000);
  const old = await failure(call(importConversations, { source: SOURCE }), {
    folder,
  });
  assert.equal(old._tag, "OlderExport");
});

test("an import takes no keepMissing: false, so it never removes more than an upload would", async () => {
  const { result } = await run(
    // @ts-expect-error -- the type refuses it too; an agent's call has no types.
    call(importConversations, { keepMissing: false, source: SOURCE })
  );
  assert.ok(result._tag === "Failure");
});
