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
import { Effect, Fiber, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, implement, memoryState, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import {
  deleteObject,
  listObjects,
  presignUrl,
} from "iii-effect-adapters/storage";
import { stateGet, stateSet } from "iii-effect/state";
import { afterAll, test, vi } from "vitest";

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
import { download } from "../src/storage.ts";
import { conversations, dataDir, HIDDEN, zip } from "./fixture.ts";

// --- A stand-in for iii's storage worker: objects in memory, signed GETs from a local listener. --

const objects = new Map<string, { bytes: Buffer; modified: string }>();
/** Whether storage answers nothing. */
let isStorageAway = false;
/** The setting of that name. */
let importOnUpload = true;
/** iii's state, which outlives a worker: one for the file. */
const state = memoryState();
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
    Effect.sync(() => {
      if (isStorageAway) {
        throw new Error("the storage worker broke");
      }
      return {
        next_cursor: null,
        objects: [...objects.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, { bytes, modified }]) => ({
            key,
            last_modified: modified,
            size: bytes.length,
          })),
      };
    })
  ),
  implement(deleteObject, ({ key }) =>
    Effect.sync(() => ({ deleted: objects.delete(key) }))
  ),
  implement(presignUrl, ({ key }) =>
    Effect.succeed({
      expires_at: "2099-01-01T00:00:00Z",
      url: `http://127.0.0.1:${port}/${encodeURIComponent(key)}`,
    })
  ),
];

// --- A stand-in for chat-history's ingest: keeps what the source hands over. --------------------

let handed: Incoming[] = [];
let begun = 0;
/** Whether chat-history has a newer export in by the time the import opens. */
let isOutrun = false;
let uploadedAt: number | null | undefined;
let startedAt = 0;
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
      ({ startedAt, uploadedAt } = input);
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
          kept: 0,
          notRemoved: 0,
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
        importOnUpload,
        prefix: "chatgpt/",
      })
    ),
    Layer.provideMerge(
      testLayer({
        name: manifest.name,
        state,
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
  // An import deletes no export.
  assert.deepEqual([...objects.keys()].toSorted(), [
    "chatgpt/newer.zip",
    "chatgpt/older.zip",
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
  assert.equal(JSON.stringify(event?.import).includes('"skipped":1'), true);
});

const uploaded = async (name: string) =>
  await run(
    call(onExportUploaded, { bucket: "chat-history", key: `chatgpt/${name}` })
  );
const BOTH = ["chatgpt/december.zip", "chatgpt/november.zip"];
const stored = () => [...objects.keys()].toSorted();

test("an import deletes no export, in whatever order they come", async () => {
  // Several wait, and none was ever read.
  objects.clear();
  put("chatgpt/november.zip", exportZip(), "2026-11-30T00:00:00Z");
  put("chatgpt/december.zip", exportZip(), "2026-12-20T00:00:00Z");
  const waiting = await run(call(importExport, {}));
  assert.ok(waiting.result._tag === "Success");
  assert.deepEqual(stored(), BOTH);
  // November's comes a second after December's, and cuts it off.
  objects.clear();
  put("chatgpt/december.zip", exportZip(), "2026-12-20T00:00:00Z");
  put("chatgpt/november.zip", exportZip(), "2026-12-20T00:00:01Z");
  await Promise.all([uploaded("december.zip"), uploaded("november.zip")]);
  assert.deepEqual(stored(), BOTH);
  // December's is in when November's is uploaded.
  objects.clear();
  put("chatgpt/december.zip", exportZip(), "2026-12-20T00:00:00Z");
  await uploaded("december.zip");
  put("chatgpt/november.zip", exportZip(), "2026-12-21T00:00:00Z");
  await uploaded("november.zip");
  assert.deepEqual(stored(), BOTH);
});

/** What an import without a name reads at that moment. */
const readAt = async (moment: string) => {
  vi.setSystemTime(moment);
  const { events, result } = await run(call(importExport, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const event = events.find(
    ({ action }) => action === "chat-history-chatgpt::import"
  );
  return JSON.stringify(event?.import);
};

test.for([true, false])(
  "an upload dated ahead does not become the newest once that date passed, imported when it came: %s",
  async (imports, { onTestFinished }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
      importOnUpload = true;
    });
    objects.clear();
    importOnUpload = imports;
    vi.setSystemTime("2026-12-20T00:00:00Z");
    put("chatgpt/ahead.zip", exportZip(), "2026-12-22T00:00:00Z");
    const ahead = await uploaded("ahead.zip");
    assert.ok(ahead.result._tag === "Success");
    assert.equal(ahead.result.success.imported, imports);
    put("chatgpt/right.zip", exportZip(), "2026-12-20T01:00:00Z");
    assert.match(await readAt("2026-12-20T01:00:01Z"), /right\.zip/u);
    assert.match(await readAt("2026-12-25T00:00:00Z"), /right\.zip/u);
  }
);

const WHILE_READ = [
  {
    change: () => {
      objects.delete("chatgpt/now.zip");
    },
    what: "deleted",
  },
  {
    change: () => {
      put("chatgpt/now.zip", exportZip([]), "2026-12-01T00:00:01Z");
    },
    what: "uploaded again under its name",
  },
];
test.for(WHILE_READ)(
  "an export $what while it is read puts nothing in the index",
  async ({ change }) => {
    objects.clear();
    handed = [];
    begun = 0;
    put("chatgpt/now.zip", exportZip());
    meanwhile = change;
    const { result } = await run(call(importExport, {}));
    assert.ok(result._tag === "Failure");
    assert.match(result.failure.message, /while it was read/u);
    assert.deepEqual(handed, []);
    // It never opened, so it cut no other import off.
    assert.equal(begun, 0);
  }
);

test("an import says when it started, before it looked for an export", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  objects.clear();
  put("chatgpt/now.zip", exportZip());
  vi.setSystemTime("2026-12-20T00:00:00Z");
  meanwhile = () => {
    vi.setSystemTime("2026-12-20T00:10:00Z");
  };
  await uploaded("now.zip");
  assert.equal(startedAt, Date.parse("2026-12-20T00:00:00Z"));
});

/** The uploads dated ahead, as iii's state holds them. */
const AHEAD = { key: "dated-ahead", scope: "chat-history-chatgpt" };

test("an upload dated ahead is the same one although two listings first saw it at different times", async () => {
  objects.clear();
  put("chatgpt/ahead.zip", exportZip(), "2099-01-01T00:00:00Z");
  meanwhile = () => {
    const id = `${Date.parse("2099-01-01T00:00:00Z")} chatgpt/ahead.zip`;
    state(stateSet.id, { ...AHEAD, value: { [id]: 1 } });
  };
  const { result } = await run(call(importExport, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
});

test("no name of an export that is gone stays in iii's state", async () => {
  const names = async () => {
    const { result } = await run(call(stateGet, AHEAD));
    assert.ok(result._tag === "Success");
    return JSON.stringify(result.success);
  };
  objects.clear();
  put("chatgpt/ahead.zip", exportZip(), "2099-01-01T00:00:00Z");
  await run(call(describe, {}));
  assert.match(await names(), /ahead\.zip/u);
  await run(call(forgetExports, {}));
  assert.equal(await names(), "{}");
});

test("a stored configuration that still says deleteAfterImport opens", () => {
  const value = Schema.decodeUnknownSync(Schema.toCodecJson(settings.schema))({
    deleteAfterImport: false,
    prefix: "mine/",
  });
  assert.equal(value.prefix, "mine/");
  assert.equal("deleteAfterImport" in value, false);
});

test("an export a newer one has outrun is OlderExport, for an upload too, and stays", async () => {
  objects.clear();
  put("chatgpt/late.zip", exportZip());
  isOutrun = true;
  const { result } = await run(call(importExport, {}));
  const late = await run(
    call(onExportUploaded, { bucket: "chat-history", key: "chatgpt/late.zip" })
  );
  isOutrun = false;
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "OlderExport");
  assert.ok(late.result._tag === "Success");
  assert.equal(late.result.success.imported, false);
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
  assert.deepEqual(
    result.success.exports?.map((each) => [each.name, each.uploadedAt]),
    [
      ["b.zip", "2026-11-01T00:00:00.000Z"],
      ["a.zip", "2026-10-01T00:00:00.000Z"],
    ]
  );
  assert.equal(
    result.success.exports?.[0]?.size,
    objects.get("chatgpt/b.zip")?.bytes.length
  );
  // Storage not answering is not an empty bucket.
  isStorageAway = true;
  const away = await run(call(describe, {}));
  isStorageAway = false;
  assert.ok(away.result._tag === "Success");
  assert.equal(away.result.success.exports, null);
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
