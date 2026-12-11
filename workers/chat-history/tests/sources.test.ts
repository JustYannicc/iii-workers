import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { call } from "iii-effect";

import {
  archive,
  archiveAll,
  continueConversation,
  deleteAll,
  move,
  sharedLinks,
  unarchive,
  unshare,
  importConversations,
  ingestAdd,
  ingestBegin,
  ingestFinish,
  list,
  remove,
  rename,
  search,
  share,
  status,
} from "../src/contracts.ts";
import {
  chats,
  dataDir,
  failure,
  offer,
  raised,
  refuseNext,
  renamed,
  run,
  shared,
  SOURCE,
  STANDIN_CAN,
  value,
} from "./support.ts";

await test("an import goes through the source; a second changes only what changed", async () => {
  const folder = dataDir();
  offer(chats());
  const first = await value(call(importConversations, { source: SOURCE }), {
    folder,
  });
  assert.deepEqual(first.conversations, {
    added: 3,
    changed: 0,
    removed: 0,
    unchanged: 0,
  });
  assert.equal(first.messages, 8);
  assert.equal(first.source, SOURCE);
  assert.equal(first.file, "export-1.zip");
  const [sourdough, taxes] = chats();
  assert.ok(sourdough !== undefined && taxes !== undefined);
  offer(
    [{ ...sourdough, title: "Sourdough, part two" }, taxes],
    "export-2.zip"
  );
  const again = await value(call(importConversations, { source: SOURCE }), {
    folder,
  });
  assert.deepEqual(again.conversations, {
    added: 0,
    changed: 1,
    removed: 1,
    unchanged: 1,
  });
  offer([taxes], "export-3.zip");
  const kept = await value(
    call(importConversations, { keepMissing: true, source: SOURCE }),
    { folder }
  );
  assert.equal(kept.conversations.removed, 0);
});

await test("a source that is not running is NoSource; its own failure passes through typed", async () => {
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

await test("an import raises on-conversations-changed with ids, and an unchanged one raises nothing", async () => {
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
    removed: 0,
    unchanged: 0,
  });
  assert.deepEqual(dispatched, ["remote"]);
};

await test("an import whose raise times out still succeeds", async () => {
  await importWhileRaiseFails("TIMEOUT");
});

await test("an import whose raise the engine refuses still succeeds", async () => {
  await importWhileRaiseFails("FORBIDDEN");
});

await test("status names each source, what it says of itself, and what the index holds", async () => {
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
  assert.equal(row.newest, "2026-09-20T07:30:05.000Z");
  assert.equal(row.running?.route, "export");
  assert.deepEqual(row.running?.waiting, ["export-1.zip"]);
  const stopped = await value(call(status, {}), {
    folder,
    withoutSource: true,
  });
  assert.equal(stopped.sources[0]?.running, null);
  assert.equal(stopped.sources[0]?.conversations, 3);
});

await test("an action the source can do is done there and in the index; one it cannot is refused with its reason", async () => {
  const folder = dataDir();
  offer(chats());
  const done = await value(
    Effect.gen(function* actions() {
      yield* call(importConversations, { source: SOURCE });
      yield* call(rename, {
        conversationId: "conv-puppy",
        title: "Chewed sofa",
      });
      return yield* call(search, { mode: "words", query: "chewed" });
    }),
    { folder }
  );
  assert.ok(renamed.includes("conv-puppy"));
  assert.deepEqual(done.hits[0]?.matchedBy, ["title"]);
  const refused = await failure(
    call(archive, { conversationId: "conv-puppy" }),
    {
      folder,
    }
  );
  assert.equal(refused._tag, "NeedsAnotherRoute");
  assert.match(refused.message, /cannot change the assistant/u);
  assert.match(refused.message, /live source in the person's own session/u);
  const never = await failure(call(remove, { conversationId: "conv-puppy" }), {
    folder,
  });
  assert.equal(never._tag, "NotPossible");
  assert.match(never.message, /keeps every conversation/u);
  const unknown = await failure(call(share, { conversationId: "conv-nope" }), {
    folder,
  });
  assert.equal(unknown._tag, "NotFound");
  const away = await failure(
    call(rename, { conversationId: "conv-puppy", title: "x" }),
    {
      folder,
      withoutSource: true,
    }
  );
  assert.equal(away._tag, "NoSource");
  const listed = await value(call(list, {}), { folder });
  assert.equal(listed.total, 3);
});

await test("a batch for an import the index does not know is ImportGone", async () => {
  const gone = await failure(
    call(ingestAdd, { conversations: chats(), importId: "no-such-import" })
  );
  assert.equal(gone._tag, "ImportGone");
});

await test("an older import still open when a newer one begins is replaced: it can no longer remove anything", async () => {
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
      });
      yield* call(ingestAdd, {
        conversations: [sourdough],
        importId: older.importId,
      });
      const newer = yield* call(ingestBegin, {
        file: "new.zip",
        source: SOURCE,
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

await test("the same conversation twice in one batch counts once, the first copy kept", async () => {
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
    removed: 0,
    unchanged: 0,
  });
  const found = await value(call(search, { mode: "words", query: "copy" }), {
    folder,
  });
  assert.equal(found.hits.length, 0);
});

await test("a source that fails an action for a reason of its own says so, typed", async () => {
  const folder = dataDir();
  offer(chats());
  const refused = await failure(
    Effect.andThen(
      call(importConversations, { source: SOURCE }),
      call(rename, { conversationId: "conv-puppy", title: "refused" })
    ),
    { folder }
  );
  assert.equal(refused._tag, "ActionFailed");
  assert.match(refused.message, /refused the title/u);
});

await test("share with a source that cannot share fails as that source says, before asking the person", async () => {
  const folder = dataDir();
  offer(chats());
  shared.length = 0;
  STANDIN_CAN.share = "another-route";
  try {
    const refused = await failure(
      Effect.andThen(
        call(importConversations, { source: SOURCE }),
        call(share, { conversationId: "conv-puppy" })
      ),
      { folder }
    );
    assert.equal(refused._tag, "NeedsAnotherRoute");
    assert.deepEqual(shared, []);
  } finally {
    STANDIN_CAN.share = "done";
  }
});

await test("share waits for the person: even a source that can share is never asked to", async () => {
  const folder = dataDir();
  offer(chats());
  shared.length = 0;
  const refused = await failure(
    Effect.andThen(
      call(importConversations, { source: SOURCE }),
      call(share, { conversationId: "conv-puppy" })
    ),
    { folder }
  );
  assert.equal(refused._tag, "NeedsPersonApproval");
  assert.match(refused.message, /nothing was shared/u);
  assert.deepEqual(shared, []);
});

await test("every other action in the assistant refuses with the route that could do it", async () => {
  const folder = dataDir();
  offer(chats());
  await value(call(importConversations, { source: SOURCE }), { folder });
  const asked = [
    call(continueConversation, {
      conversationId: "conv-puppy",
      message: "and then?",
    }),
    call(move, { conversationId: "conv-puppy", project: "Home" }),
    call(unarchive, { conversationId: "conv-taxes" }),
    call(unshare, { conversationId: "conv-puppy" }),
    call(sharedLinks, { source: SOURCE }),
    call(archiveAll, { source: SOURCE }),
    call(deleteAll, { source: SOURCE }),
  ];
  const refused = await Promise.all(
    asked.map(async (effect) => await failure(effect, { folder }))
  );
  for (const each of refused) {
    assert.equal(each._tag, "NeedsAnotherRoute");
    assert.match(each.message, /live source in the person's own session/u);
  }
  const listed = await value(call(list, {}), { folder });
  assert.equal(listed.total, 3);
});
