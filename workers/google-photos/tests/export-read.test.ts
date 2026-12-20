// google-photos::exports::read against a Takeout archive built in memory: google-drive stands in
// for Drive, answering each byte range of it, and a server on loopback stands in for the signed
// upload address storage gives. Nothing reaches Google or a real bucket.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { AnswerTooLarge } from "connect/contracts";
import { withConnect } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { downloadFile, WholeOnly } from "google-drive/contracts";
import { call, implement, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { readExport, UnreadableArchive } from "../src/contracts.ts";
import { functions as served } from "../src/functions.ts";
import { settings } from "../src/settings.ts";
import { deleteObject, presignUrl } from "../src/takeout-store.ts";
import { archiveOf } from "./takeout-archive.ts";

const PHOTO = Buffer.alloc(9 * 1024 * 1024, 3);
const META = Buffer.from(
  JSON.stringify({ photoTakenTime: { timestamp: "1733050800" } })
);
const ENTRIES = [
  { data: PHOTO, path: "Takeout/Google Photos/Été 2024/IMG_0001.jpg" },
  {
    data: META,
    deflate: true,
    path: "Takeout/Google Photos/Été 2024/IMG_0001.jpg.json",
  },
  {
    data: Buffer.alloc(3000, 9),
    deflate: true,
    path: "Takeout/Google Photos/Photos from 2023/VID_0002.mp4",
  },
];

/** google-drive serving one archive in ranges, every range it was asked for recorded. */
const driveWith = (archive: Buffer, mime = "application/zip") => {
  const ranges: { readonly offset: number; readonly length: number }[] = [];
  const layer = serve(
    implement(downloadFile, (input) =>
      Effect.gen(function* download() {
        if (mime.startsWith("application/vnd.google-apps.")) {
          return yield* new WholeOnly({ mime_type: mime });
        }
        const range = input.range ?? { length: archive.length, offset: 0 };
        ranges.push(range);
        const part = archive.subarray(
          range.offset,
          range.offset + range.length
        );
        return {
          base64: part.toString("base64"),
          id: input.id,
          mime_type: mime,
          name: "takeout-20261201T080000Z-001.zip",
          part: { offset: range.offset, total: archive.length },
          size: part.length,
        };
      })
    )
  );
  return { layer, ranges };
};

/** A server on loopback taking signed uploads; what each upload carried is recorded. */
const storageAt = async (status = 200) => {
  const uploads: {
    readonly body: Buffer;
    readonly path: string;
    readonly type: string;
  }[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      uploads.push({
        body: Buffer.concat(chunks),
        path: request.url ?? "",
        type: request.headers["content-type"] ?? "",
      });
      response.statusCode = status;
      response.end();
    });
  });
  server.listen(0, "127.0.0.1");
  onTestFinished(() => {
    server.close();
  });
  await once(server, "listening");
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(server.address());
  const deleted: string[] = [];
  const layer = serve(
    implement(presignUrl, (input) =>
      Effect.succeed({
        url: `http://127.0.0.1:${port}/${input.bucket}/${encodeURIComponent(input.key)}`,
      })
    ),
    implement(deleteObject, (input) =>
      Effect.sync(() => {
        deleted.push(input.key);
        return { deleted: true };
      })
    )
  );
  return { deleted, layer, uploads };
};

const run = async (
  archive: Buffer,
  input: typeof readExport.input.Type,
  options: {
    readonly mime?: string;
    readonly maxMegabytes?: number;
    readonly storageStatus?: number;
  } = {}
) => {
  const drive = driveWith(archive, options.mime);
  const storage = await storageAt(options.storageStatus);
  const { run: calling } = withConnect(
    Layer.mergeAll(
      served.pipe(
        Layer.provide(
          settings.of({
            batchConcurrency: 1,
            exportBucket: "photos",
            exportEntryMaxMegabytes: options.maxMegabytes ?? 200,
          })
        )
      ),
      drive.layer,
      storage.layer
    ),
    { body: {}, status: 200 }
  );
  return {
    drive,
    result: await calling(call(readExport, input)),
    storage,
  };
};

test("an archive is listed a page at a time, by folder, reading only its end and directory", async () => {
  const archive = archiveOf(ENTRIES, { zip64: true });
  const first = await run(archive, { archive_id: "takeout-1", limit: 2 });
  assert.ok(first.result._tag === "Success", JSON.stringify(first.result));
  assert.deepEqual(first.result.success.entries, [
    {
      folder: "Été 2024",
      bytes: PHOTO.length,
      path: ENTRIES[0]?.path,
      taken_at: null,
      type: "PHOTO",
    },
    {
      folder: "Été 2024",
      bytes: META.length,
      path: ENTRIES[1]?.path,
      taken_at: null,
      type: "METADATA",
    },
  ]);
  assert.equal(first.result.success.file, null);
  const read = first.drive.ranges.reduce((sum, each) => sum + each.length, 0);
  assert.ok(read < 100_000, `read ${read} of ${archive.length} bytes`);
  const cursor = first.result.success.next_cursor ?? "";
  const second = await run(archive, { archive_id: "takeout-1", cursor });
  assert.ok(second.result._tag === "Success");
  assert.deepEqual(
    second.result.success.entries.map(({ folder, type }) => ({
      folder,
      type,
    })),
    [{ folder: "Photos from 2023", type: "VIDEO" }]
  );
  assert.equal(second.result.success.next_cursor, null);
});

test("a file is copied into storage whole, stored or deflated, in ranges no larger than a page", async () => {
  const archive = archiveOf(ENTRIES);
  const cases = [
    [ENTRIES[0]?.path ?? "", PHOTO, "image/jpeg"],
    [ENTRIES[1]?.path ?? "", META, "application/json"],
  ] as const;
  const copies = await Promise.all(
    cases.map(
      async ([path]) => await run(archive, { archive_id: "takeout-1", path })
    )
  );
  for (const [index, { drive, result, storage }] of copies.entries()) {
    const [path, bytes, type] = cases[index] ?? ["", Buffer.alloc(0), ""];
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success.file, {
      bucket: "photos",
      key: `takeout/takeout-1/${path}`,
    });
    assert.equal(storage.uploads.length, 1);
    assert.equal(storage.uploads[0]?.body.equals(bytes), true);
    assert.equal(storage.uploads[0]?.type, type);
    assert.ok(drive.ranges.every((each) => each.length <= 4 * 1024 * 1024));
  }
});

test("a .tgz, a Google file, a missing path, a file over the setting and a strange cursor are refused", async () => {
  const archive = archiveOf(ENTRIES);
  const reasons = [
    await run(Buffer.alloc(4096, 0x1f), { archive_id: "takeout-1" }),
    await run(
      archive,
      { archive_id: "doc" },
      {
        mime: "application/vnd.google-apps.document",
      }
    ),
    await run(archive, { archive_id: "takeout-1", path: "Takeout/none.jpg" }),
    await run(
      archive,
      { archive_id: "takeout-1", path: ENTRIES[0]?.path ?? "" },
      { maxMegabytes: 1 }
    ),
    await run(archive, { archive_id: "takeout-1", cursor: "elsewhere" }),
  ].map(({ result, storage }) => {
    assert.equal(storage.uploads.length, 0);
    assert.ok(
      result._tag === "Failure" && result.failure instanceof UnreadableArchive,
      JSON.stringify(result)
    );
    return result.failure.reason;
  });
  assert.deepEqual(
    reasons.map((reason) => reason.split(" ").slice(0, 4).join(" ")),
    [
      "it has no end",
      "it is not a",
      "it holds no file",
      "that file is 9",
      "the cursor is not",
    ]
  );
});

test("a copy that does not match the archive is deleted and refused", async () => {
  const archive = archiveOf(ENTRIES);
  // The stored photo's CRC-32 in its central directory entry, made wrong. Its name there is
  // followed by the next entry's signature (no extra field, no comment); its path is a prefix of
  // its JSON's, so the name alone would match that entry instead. The entry starts 46 bytes
  // before the name.
  const path = ENTRIES[0]?.path ?? "";
  const entryAt =
    archive.indexOf(
      Buffer.concat([
        Buffer.from(path, "utf-8"),
        Buffer.from([0x50, 0x4b, 0x01, 0x02]),
      ])
    ) - 46;
  const broken = Buffer.from(archive);
  broken.writeUInt32LE(0xde_ad_be_ef, entryAt + 16);
  const { result, storage } = await run(broken, {
    archive_id: "takeout-1",
    path,
  });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnreadableArchive,
    JSON.stringify(result)
  );
  assert.deepEqual(storage.deleted, [`takeout/takeout-1/${path}`]);
});

test("a file that cannot be unpacked is refused as the archive's fault, not storage's", async () => {
  const archive = archiveOf(ENTRIES);
  // The JSON's deflated data, in its own header's wake, made into a block type deflate refuses.
  const name = Buffer.from(ENTRIES[1]?.path ?? "", "utf-8");
  const broken = Buffer.from(archive);
  broken.fill(
    0xff,
    archive.indexOf(name) + name.length,
    archive.indexOf(name) + name.length + 4
  );
  const { result } = await run(broken, {
    archive_id: "takeout-1",
    path: ENTRIES[1]?.path ?? "",
  });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnreadableArchive,
    JSON.stringify(result)
  );
  assert.match(result.failure.reason, /could not be unpacked|other bytes/u);
});

test("a folder is the place in the path, whatever language Takeout named it in, and a path that leaves its prefix is never copied", async () => {
  const archive = archiveOf([
    {
      data: PHOTO.subarray(0, 10),
      path: "Takeout/Google Fotos/Fotos von 2023/IMG_1.jpg",
    },
    {
      data: PHOTO.subarray(0, 10),
      path: "Takeout/Google Fotos/../../escape.jpg",
    },
  ]);
  const listed = await run(archive, { archive_id: "takeout-1" });
  assert.ok(listed.result._tag === "Success");
  assert.deepEqual(
    listed.result.success.entries.map(({ folder }) => folder),
    ["Fotos von 2023", ".."]
  );
  const copied = await run(archive, {
    archive_id: "takeout-1",
    path: "Takeout/Google Fotos/../../escape.jpg",
  });
  assert.equal(copied.storage.uploads.length, 0);
  assert.ok(
    copied.result._tag === "Failure" &&
      copied.result.failure instanceof UnreadableArchive
  );
  assert.match(copied.result.failure.reason, /cannot name a file in storage/u);
});

test("a google-drive that reads no range says so, rather than blaming the archive", async () => {
  const archive = archiveOf(ENTRIES);
  // As google-drive before ranges: the `range` it does not know is dropped, the whole file comes.
  const before = serve(
    implement(downloadFile, (input) =>
      Effect.succeed({
        base64: archive.toString("base64"),
        id: input.id,
        mime_type: "application/zip",
        name: "takeout-20261201T080000Z-001.zip",
        size: archive.length,
      })
    )
  );
  const storage = await storageAt();
  const { run: calling } = withConnect(
    Layer.mergeAll(
      served.pipe(
        Layer.provide(
          settings.of({
            batchConcurrency: 1,
            exportBucket: "photos",
            exportEntryMaxMegabytes: 64,
          })
        )
      ),
      before,
      storage.layer
    ),
    { body: {}, status: 200 }
  );
  const result = await calling(call(readExport, { archive_id: "takeout-1" }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "ServiceRefused",
    JSON.stringify(result)
  );
  assert.match(result.failure.reason, /reads no byte range/u);
});

test("a google-drive that reads no range on a large archive says so too, not that the answer was large", async () => {
  const before = serve(
    implement(downloadFile, () =>
      Effect.fail(
        new AnswerTooLarge({
          bytes: 2_000_000_000,
          most: 10_485_760,
          service: "Google Drive",
        })
      )
    )
  );
  const storage = await storageAt();
  const { run: calling } = withConnect(
    Layer.mergeAll(
      served.pipe(
        Layer.provide(
          settings.of({
            batchConcurrency: 1,
            exportBucket: "photos",
            exportEntryMaxMegabytes: 64,
          })
        )
      ),
      before,
      storage.layer
    ),
    { body: {}, status: 200 }
  );
  const result = await calling(call(readExport, { archive_id: "takeout-1" }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "ServiceRefused",
    JSON.stringify(result)
  );
  assert.match(result.failure.reason, /reads no byte range/u);
});

test("storage refusing the copy is a refusal to fix, not a reason to try again", async () => {
  const { result } = await run(
    archiveOf(ENTRIES),
    { archive_id: "takeout-1", path: ENTRIES[1]?.path ?? "" },
    { storageStatus: 404 }
  );
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "ServiceRefused",
    JSON.stringify(result)
  );
  assert.equal(result.failure.status, 404);
});

for (const [error, status] of [
  ['{"code":"UNKNOWN_BUCKET","message":"no bucket photos"}', 404],
  ['{"code":"BUCKET_UNAVAILABLE","stage":"auth","message":"rejected"}', 400],
  [
    '{"code":"BUCKET_UNAVAILABLE","stage":"endpoint","message":"no worker"}',
    null,
  ],
  [
    '{"code":"BUCKET_UNAVAILABLE","stage":"secrets","message":"no answer"}',
    null,
  ],
  ['{"code":"PROVIDER_ERROR","message":"S3 slow"}', null],
] as const) {
  test(`storage failing with ${error.slice(9, 40)} is ${status === null ? "a reason to try later" : "a refusal to fix"}`, async () => {
    // As iii's storage worker fails: invocation_failed, its own code in JSON in the message.
    const failing = serve(
      implement(presignUrl, () =>
        Effect.die(new Error(`handler error: ${error}`))
      )
    );
    const drive = driveWith(archiveOf(ENTRIES));
    const { run: calling } = withConnect(
      Layer.mergeAll(
        served.pipe(
          Layer.provide(
            settings.of({
              batchConcurrency: 1,
              exportBucket: "photos",
              exportEntryMaxMegabytes: 64,
            })
          )
        ),
        drive.layer,
        failing
      ),
      { body: {}, status: 200 }
    );
    const result = await calling(
      call(readExport, {
        archive_id: "takeout-1",
        path: ENTRIES[1]?.path ?? "",
      })
    );
    assert.ok(result._tag === "Failure", JSON.stringify(result));
    if (status === null) {
      assert.equal(result.failure._tag, "ServiceUnavailable");
    } else {
      assert.ok(result.failure._tag === "ServiceRefused");
      assert.equal(result.failure.status, status);
    }
  });
}
