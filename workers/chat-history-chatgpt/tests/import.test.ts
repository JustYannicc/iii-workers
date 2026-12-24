import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

import {
  ingestAdd,
  ingestBegin,
  ingestFinish,
  OlderExport,
} from "chat-history/contracts";
import type { Incoming, NotKept } from "chat-history/contracts";
import { Effect, Fiber, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { afterAll, test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import {
  describe,
  forgetExports,
  importExport,
  onExportUploaded,
} from "../src/contracts.ts";
import {
  describeLive,
  forgetExportsLive,
  importLive,
  onExportUploadedLive,
} from "../src/importer.ts";
import { settings } from "../src/settings.ts";
import {
  deleteObject,
  download,
  listObjects,
  presignUrl,
} from "../src/storage.ts";
import { conversations, dataDir, HIDDEN, zip } from "./fixture.ts";

// --- A stand-in for iii's storage worker: objects in memory, signed GETs from a local listener. --

const objects = new Map<string, { bytes: Buffer; modified: string }>();
/** Runs once, when an export is asked for: what happens in the bucket while it is read. */
let meanwhile: (() => void) | null = null;
// An export whose transfer never finishes. Its first part is far more than the sockets hold, so
// once it is sent, the worker is reading the body.
const ENDLESS = "chatgpt/endless.zip";
const FIRST_PART = 32 * 1024 * 1024;
const endless = {
  ended: Promise.withResolvers<null>(),
  reading: Promise.withResolvers<null>(),
};
const listener = createServer((request, response) => {
  const key = decodeURIComponent((request.url ?? "/").slice(1));
  if (key === ENDLESS) {
    response.on("close", () => {
      endless.ended.resolve(null);
    });
    response.writeHead(200, { "content-length": String(2 * FIRST_PART) });
    response.write(Buffer.alloc(FIRST_PART), () => {
      endless.reading.resolve(null);
    });
    return;
  }
  const found = objects.get(key);
  if (found === undefined) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200).end(found.bytes);
  meanwhile?.();
  meanwhile = null;
});
listener.listen(0, "127.0.0.1");
await once(listener, "listening");
const address = listener.address();
const port = typeof address === "object" && address !== null ? address.port : 0;

const put = (key: string, bytes: Buffer, modified = "2026-12-01T00:00:00Z") => {
  objects.set(key, { bytes, modified });
};

/** A zip of the made-up export, as ChatGPT sends it. */
const exportZip = (chats: unknown[] = conversations()) => {
  const file = path.join(dataDir(), "export.zip");
  zip(file, {
    "chat.html": "<html></html>",
    "conversations.json": JSON.stringify(chats),
  });
  return readFileSync(file);
};

const storageStandIn = [
  implement(listObjects, ({ prefix }) =>
    Effect.sync(() => ({
      next_cursor: null,
      objects: [...objects.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, { bytes, modified }]) => ({
          key,
          last_modified: modified,
          size: bytes.length,
        })),
    }))
  ),
  implement(deleteObject, ({ key }) =>
    Effect.sync(() => ({ deleted: objects.delete(key) }))
  ),
  implement(presignUrl, ({ key }) =>
    Effect.succeed({
      url: `http://127.0.0.1:${port}/${encodeURIComponent(key)}`,
    })
  ),
];

// --- A stand-in for chat-history's ingest: keeps what the source hands over. --------------------

let handed: Incoming[] = [];
let begun = 0;
/** What chat-history did not take of an export. */
let worse = { kept: 0, notRemoved: 0 };
/** Whether chat-history has a newer export in by the time the import opens. */
let isOutrun = false;
let uploadedAt: number | null | undefined;
let finished: {
  keepMissing: boolean;
  notKept: NotKept | undefined;
  skipped: number;
} | null = null;
const NOTHING = { files: 0, otherVersions: 0, toolTexts: 0 };
/** The made-up export's: an answer made again, and code the assistant ran. */
const LEFT = { files: 0, otherVersions: 1, toolTexts: 1 };
const ingestStandIn = [
  implement(ingestBegin, (input) =>
    Effect.gen(function* begin() {
      if (isOutrun) {
        return yield* new OlderExport({ file: input.file, source: "chatgpt" });
      }
      ({ uploadedAt } = input);
      begun += 1;
      handed = [];
      finished = null;
      return { importId: "import-1" };
    })
  ),
  implement(ingestAdd, ({ conversations: batch }) =>
    Effect.sync(() => {
      handed.push(...batch);
      return { received: batch.length };
    })
  ),
  implement(ingestFinish, ({ keepMissing, notKept, skipped }) =>
    Effect.sync(() => {
      finished = { keepMissing, notKept, skipped };
      return {
        conversations: {
          added: handed.length,
          changed: 0,
          removed: 0,
          repeated: 0,
          unchanged: 0,
          ...worse,
        },
        file: "export.zip",
        meaning: "off" as const,
        messages: handed.reduce((sum, chat) => sum + chat.messages.length, 0),
        notKept: notKept ?? NOTHING,
        skipped,
        source: "chatgpt",
      };
    })
  ),
];

const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) => {
  const events: WideEvent[] = [];
  const worker = serve(
    describeLive,
    importLive,
    forgetExportsLive,
    onExportUploadedLive,
    ...storageStandIn,
    ...ingestStandIn
  ).pipe(
    Layer.provide(
      settings.of({
        batchSize: 2,
        bucket: "chat-history",
        deleteAfterImport: true,
        importOnUpload: true,
        prefix: "chatgpt/",
      })
    ),
    Layer.provideMerge(
      testLayer({
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
  return { events, result };
};

test("imports the newest export in the bucket, in batches, into chat-history", async () => {
  objects.clear();
  put("chatgpt/older.zip", exportZip([]), "2026-11-01T00:00:00Z");
  put("chatgpt/newer.zip", exportZip(), "2026-12-01T00:00:00Z");
  put("elsewhere/other.zip", exportZip(), "2026-12-05T00:00:00Z");
  const { events, result } = await run(call(importExport, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.conversations.added, 3);
  assert.deepEqual(
    handed.map((chat) => chat.id),
    ["conv-sourdough", "conv-taxes", "conv-puppy"]
  );
  assert.deepEqual(finished, {
    keepMissing: false,
    notKept: LEFT,
    skipped: 0,
  });
  assert.equal(
    events.filter((event) => event.action === "chat-history::ingest::add")
      .length,
    2
  );
  const written = JSON.stringify(events);
  for (const text of ["Sourdough", "acetone", "sofa", ...HIDDEN]) {
    assert.equal(written.includes(text), false, text);
  }
  // The export just read stays; the one before it goes, and what is elsewhere is not looked at.
  assert.deepEqual([...objects.keys()].toSorted(), [
    "chatgpt/newer.zip",
    "elsewhere/other.zip",
  ]);
});

// Interrupted itself, as a stopping worker interrupts the import it is part of.
test("a download cancelled halfway ends the transfer from storage", async () => {
  const { result } = await run(
    Effect.gen(function* cancelled() {
      const downloading = yield* Effect.forkChild(
        Effect.scoped(download("chat-history", ENDLESS))
      );
      yield* Effect.promise(async () => await endless.reading.promise);
      yield* Fiber.interrupt(downloading);
      yield* Effect.promise(async () => await endless.ended.promise);
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
});

test("an export uploaded before notBefore is refused unread; the same moment is not before it", async () => {
  objects.clear();
  begun = 0;
  const modified = "2026-12-01T00:00:00Z";
  const uploaded = Date.parse(modified);
  put("chatgpt/a.zip", exportZip(), modified);
  const older = await run(call(importExport, { notBefore: uploaded + 1 }));
  assert.ok(older.result._tag === "Failure");
  assert.equal(older.result.failure._tag, "OlderExport");
  assert.equal(begun, 0);
  assert.ok(objects.has("chatgpt/a.zip"));
  const taken = await run(call(importExport, { notBefore: uploaded }));
  assert.ok(taken.result._tag === "Success");
  assert.equal(uploadedAt, uploaded);
});

test("an export with no date storage can say is refused once one was imported, and taken before", async () => {
  objects.clear();
  put("chatgpt/a.zip", exportZip(), "unknown");
  const refused = await run(call(importExport, { notBefore: 1 }));
  assert.ok(refused.result._tag === "Failure");
  assert.equal(refused.result.failure._tag, "OlderExport");
  const taken = await run(call(importExport, {}));
  assert.ok(taken.result._tag === "Success");
  assert.equal(uploadedAt, null);
});

test("an export's pictures and files are counted, ChatGPT's own files are not", async () => {
  objects.clear();
  const file = path.join(dataDir(), "files.zip");
  zip(file, {
    "chat.html": "<html></html>",
    "conversations.json": JSON.stringify(conversations()),
    "dalle-generations/file-A1.webp": "a picture",
    "file-B2-notes.json": "a file the person sent",
    "file-C3-photo.png": "a photo",
    "index.html": "<html></html>",
    "message_feedback.json": "[]",
    "user.json": "{}",
  });
  put("chatgpt/files.zip", readFileSync(file));
  const { result } = await run(call(importExport, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.notKept, { ...LEFT, files: 3 });
  assert.ok(objects.has("chatgpt/files.zip"));
});

test("forget-exports deletes every export the bucket holds under the prefix, and nothing else", async () => {
  objects.clear();
  put("chatgpt/a.zip", exportZip());
  put("chatgpt/conversations-001.json", Buffer.from("[]"));
  put("elsewhere/other.zip", exportZip());
  const { result } = await run(call(forgetExports, {}));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.deleted, 2);
  assert.deepEqual([...objects.keys()], ["elsewhere/other.zip"]);
});

test("says why it cannot import: nothing in the bucket, an empty export, one it cannot read", async () => {
  objects.clear();
  const none = await run(call(importExport, {}));
  assert.ok(none.result._tag === "Failure");
  assert.match(none.result.failure.message, /holds no export under chatgpt\//u);
  put("chatgpt/empty.zip", exportZip([]));
  const empty = await run(call(importExport, { file: "empty.zip" }));
  assert.ok(empty.result._tag === "Failure");
  assert.match(empty.result.failure.message, /holds no conversations/u);
  put("chatgpt/broken.zip", Buffer.from("not a zip"));
  const broken = await run(call(importExport, { file: "broken.zip" }));
  assert.ok(broken.result._tag === "Failure");
  assert.match(broken.result.failure.message, /not a zip archive/u);
  const missing = await run(call(importExport, { file: "nope.zip" }));
  assert.ok(missing.result._tag === "Failure");
  assert.match(missing.result.failure.message, /no such export/u);
});

test("a lone part of a split export, or one with unreadable entries, removes nothing", async () => {
  objects.clear();
  const [one] = conversations();
  put("chatgpt/conversations-001.json", Buffer.from(JSON.stringify([one])));
  const part = await run(call(importExport, {}));
  assert.ok(part.result._tag === "Success");
  assert.deepEqual(finished, {
    keepMissing: true,
    notKept: { ...NOTHING, otherVersions: 1 },
    skipped: 0,
  });
  objects.clear();
  put("chatgpt/odd.zip", exportZip([one, { not: "a conversation" }]));
  const odd = await run(call(importExport, {}));
  assert.ok(odd.result._tag === "Success");
  assert.deepEqual(finished, {
    keepMissing: true,
    notKept: { ...NOTHING, otherVersions: 1 },
    skipped: 1,
  });
  // An export with entries this worker could not read is their only copy: it stays.
  assert.ok(objects.has("chatgpt/odd.zip"));
});

test("an export with a conversation it could not read whole stays, and hands that one on as incomplete", async () => {
  objects.clear();
  const [one, two] = conversations();
  assert.ok(one !== undefined && two !== undefined);
  const { [Object.keys(two.mapping)[0] ?? ""]: _root, ...mapping } =
    two.mapping;
  put("chatgpt/half.zip", exportZip([one, { ...two, mapping }]));
  const { events, result } = await run(call(importExport, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    handed.map(({ id, incomplete }) => [id, incomplete === true]),
    [
      ["conv-sourdough", false],
      ["conv-taxes", true],
    ]
  );
  assert.deepEqual(finished, { keepMissing: true, notKept: LEFT, skipped: 1 });
  assert.ok(objects.has("chatgpt/half.zip"));
  const event = events.find(
    ({ action }) => action === "chat-history-chatgpt::import"
  );
  assert.equal(JSON.stringify(event?.import).includes('"deleted":0'), true);
});

/** The bucket after an import of `now.zip`, beside exports from before it. */
const leftAfter = async (now: Buffer) => {
  objects.clear();
  put("chatgpt/before.zip", exportZip(), "2026-10-01T00:00:00Z");
  put("chatgpt/undated.zip", exportZip(), "unknown");
  put("chatgpt/ahead.zip", exportZip(), "2999-01-01T00:00:00Z");
  put("chatgpt/now.zip", now, "2026-12-01T00:00:00Z");
  const { events, result } = await run(call(importExport, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  // The newest whose date can be true was read, not the one dated years ahead.
  assert.equal(JSON.stringify(events).includes('"file":"now.zip"'), true);
  return [...objects.keys()].toSorted();
};
const ALL = [
  "chatgpt/ahead.zip",
  "chatgpt/before.zip",
  "chatgpt/now.zip",
  "chatgpt/undated.zip",
];

test("an export goes only once a newer one was read whole; one whose date says nothing stays", async () => {
  assert.deepEqual(
    await leftAfter(exportZip()),
    ALL.filter((key) => key !== "chatgpt/before.zip")
  );
});

test("nothing goes for an export not read whole, or one worse than what the index has", async () => {
  const [one] = conversations();
  assert.deepEqual(
    await leftAfter(exportZip([one, { not: "a conversation" }])),
    ALL
  );
  worse = { kept: 1, notRemoved: 0 };
  assert.deepEqual(await leftAfter(exportZip()), ALL);
  worse = { kept: 0, notRemoved: 9 };
  assert.deepEqual(await leftAfter(exportZip()), ALL);
  worse = { kept: 0, notRemoved: 0 };
});

test("the older exports stay when the one just read is gone from the bucket", async () => {
  objects.clear();
  put("chatgpt/before.zip", exportZip(), "2026-10-01T00:00:00Z");
  put("chatgpt/now.zip", exportZip());
  meanwhile = () => {
    objects.delete("chatgpt/now.zip");
  };
  const { result } = await run(call(importExport, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual([...objects.keys()], ["chatgpt/before.zip"]);
});

test("an export a newer one has outrun is OlderExport, for an upload too, and stays", async () => {
  objects.clear();
  put("chatgpt/late.zip", exportZip());
  isOutrun = true;
  const { result } = await run(call(importExport, {}));
  const uploaded = await run(
    call(onExportUploaded, { bucket: "chat-history", key: "chatgpt/late.zip" })
  );
  isOutrun = false;
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "OlderExport");
  assert.ok(uploaded.result._tag === "Success");
  assert.equal(uploaded.result.success.imported, false);
  assert.ok(objects.has("chatgpt/late.zip"));
});

test("an upload under the prefix is imported; anything else is left alone", async () => {
  objects.clear();
  put("chatgpt/new.zip", exportZip());
  handed = [];
  const ours = await run(
    call(onExportUploaded, { bucket: "chat-history", key: "chatgpt/new.zip" })
  );
  assert.ok(ours.result._tag === "Success");
  assert.equal(ours.result.success.imported, true);
  assert.equal(handed.length, 3);
  const others = await Promise.all(
    [
      { bucket: "media", key: "chatgpt/new.zip" },
      { bucket: "chat-history", key: "notes/new.zip" },
      { bucket: "chat-history", key: "chatgpt/photo.png" },
    ].map(async (upload) => await run(call(onExportUploaded, upload)))
  );
  for (const other of others) {
    assert.ok(other.result._tag === "Success");
    assert.equal(other.result.success.imported, false);
  }
});

test("describes itself: an export, and what waits", async () => {
  objects.clear();
  put("chatgpt/a.zip", exportZip(), "2026-10-01T00:00:00Z");
  put("chatgpt/b.zip", exportZip(), "2026-11-01T00:00:00Z");
  const { result } = await run(call(describe, {}));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.route, "export");
  assert.deepEqual(result.success.waiting, ["b.zip", "a.zip"]);
});

test("a later file failing closes the import with what came in, removing nothing; a bad zip opens none", async () => {
  objects.clear();
  const [one] = conversations();
  const file = path.join(dataDir(), "split.zip");
  zip(file, {
    "conversations-000.json": JSON.stringify([one]),
    "conversations-001.json": "{ not json",
  });
  put("chatgpt/split.zip", readFileSync(file));
  const half = await run(call(importExport, {}));
  assert.ok(half.result._tag === "Failure");
  assert.match(
    half.result.failure.message,
    /conversations-001\.json is not JSON/u
  );
  assert.deepEqual(
    handed.map((chat) => chat.id),
    ["conv-sourdough"]
  );
  assert.deepEqual(finished, {
    keepMissing: true,
    notKept: { ...NOTHING, otherVersions: 1 },
    skipped: 1,
  });
  assert.ok(objects.has("chatgpt/split.zip"));
  begun = 0;
  put("chatgpt/broken.zip", Buffer.from("not a zip"), "2026-12-02T00:00:00Z");
  const broken = await run(call(importExport, { file: "broken.zip" }));
  assert.ok(broken.result._tag === "Failure");
  assert.equal(begun, 0);
});

// After every test: Vitest runs top-level code while it collects the tests, before any runs.
afterAll(() => {
  listener.close();
});
