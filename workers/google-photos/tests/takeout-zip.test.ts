// The zip reader against archives built in memory: what it lists, where it finds an entry's data,
// what it refuses, and that it reads only the end and the directory, never the whole archive.
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";

import { Effect, Option } from "effect";
import { test } from "vitest";

import {
  dataOf,
  directoryOf,
  entriesAt,
  entryAt,
  PAGE_BYTES,
} from "../src/takeout-zip.ts";
import type { Ranges } from "../src/takeout-zip.ts";
import { UnreadableArchive } from "../src/unreadable-archive.ts";
import { archiveOf } from "./takeout-archive.ts";

const PHOTO = Buffer.from("not really a jpeg, but bytes all the same");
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
    data: Buffer.alloc(5000, 7),
    deflate: true,
    path: "Takeout/Google Photos/Photos from 2023/VID_0002.mp4",
  },
];

/** An archive read through ranges, each read it was asked for recorded. */
const rangesOf = (archive: Buffer) => {
  const reads: { readonly offset: number; readonly length: number }[] = [];
  const ranges: Ranges<never> = {
    read: (offset, length) =>
      Effect.sync(() => {
        reads.push({ length, offset });
        return archive.subarray(offset, offset + length);
      }),
    size: archive.length,
  };
  return { ranges, reads };
};

const run = async <A, E>(effect: Effect.Effect<A, E>) =>
  await Effect.runPromise(Effect.result(effect));

for (const zip64 of [false, true]) {
  test(`every file is listed with its size and method, folders left out (zip64: ${zip64})`, async () => {
    const { ranges } = rangesOf(
      archiveOf(ENTRIES, { comment: "takeout", zip64 })
    );
    const listed = await run(
      Effect.gen(function* list() {
        const directory = yield* directoryOf(ranges);
        return yield* entriesAt(ranges, directory, directory.start, 100);
      })
    );
    assert.ok(listed._tag === "Success", JSON.stringify(listed));
    assert.deepEqual(
      listed.success.entries.map(({ method, path, size }) => ({
        method,
        path,
        size,
      })),
      [
        { method: 0, path: ENTRIES[0]?.path, size: PHOTO.length },
        { method: 8, path: ENTRIES[1]?.path, size: META.length },
        { method: 8, path: ENTRIES[2]?.path, size: 5000 },
      ]
    );
    assert.equal(listed.success.next, null);
  });

  test(`an entry's data is found from its local header and unpacks to its bytes (zip64: ${zip64})`, async () => {
    const archive = archiveOf(ENTRIES, { zip64 });
    const { ranges } = rangesOf(archive);
    const found = await run(
      Effect.gen(function* find() {
        const directory = yield* directoryOf(ranges);
        const entry = Option.getOrThrow(
          yield* entryAt(ranges, directory, ENTRIES[1]?.path ?? "")
        );
        return { entry, start: yield* dataOf(ranges, entry) };
      })
    );
    assert.ok(found._tag === "Success", JSON.stringify(found));
    const { entry, start } = found.success;
    assert.deepEqual(
      inflateRawSync(archive.subarray(start, start + entry.compressed)),
      META
    );
  });
}

test("a page holds at most the limit, and the next page goes on from where it stopped", async () => {
  const { ranges } = rangesOf(archiveOf(ENTRIES));
  const pages = await run(
    Effect.gen(function* list() {
      const directory = yield* directoryOf(ranges);
      const first = yield* entriesAt(ranges, directory, directory.start, 2);
      const second = yield* entriesAt(
        ranges,
        directory,
        first.next ?? directory.end,
        2
      );
      return [first, second];
    })
  );
  assert.ok(pages._tag === "Success");
  const [first, second] = pages.success;
  assert.equal(first?.entries.length, 2);
  assert.notEqual(first?.next, null);
  assert.deepEqual(
    second?.entries.map((entry) => entry.path),
    [ENTRIES[2]?.path]
  );
  assert.equal(second?.next, null);
});

test("listing a large archive reads its end and its directory, never its files", async () => {
  const big = Buffer.alloc(3 * PAGE_BYTES, 1);
  const { ranges, reads } = rangesOf(
    archiveOf([
      ...ENTRIES,
      { data: big, path: "Takeout/Google Photos/big.mp4" },
    ])
  );
  const listed = await run(
    Effect.gen(function* list() {
      const directory = yield* directoryOf(ranges);
      return yield* entriesAt(ranges, directory, directory.start, 100);
    })
  );
  assert.ok(listed._tag === "Success");
  assert.equal(listed.success.entries.length, 4);
  const read = reads.reduce((sum, each) => sum + each.length, 0);
  assert.ok(read < 100_000, `read ${read} bytes`);
  assert.ok(reads.every((each) => each.length <= PAGE_BYTES));
});

/** Why the reader refused, asserting it did. */
const refusal = async <A>(
  effect: Effect.Effect<A, UnreadableArchive>
): Promise<string> => {
  const result = await run(effect);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnreadableArchive,
    JSON.stringify(result)
  );
  return result.failure.reason;
};

test("what is no zip, or a broken one, or a cursor elsewhere, is refused", async () => {
  // A .tgz part, or anything else that is no zip.
  assert.match(
    await refusal(directoryOf(rangesOf(Buffer.alloc(4096, 0x1f)).ranges)),
    /no end record/u
  );
  assert.match(
    await refusal(directoryOf(rangesOf(Buffer.alloc(8)).ranges)),
    /too short/u
  );
  // The end record says zip64 but the file has no zip64 record.
  const wide = archiveOf(ENTRIES, { zip64: true });
  const locator = wide.length - 22 - 20;
  const masked = Buffer.concat([
    wide.subarray(0, locator),
    wide.subarray(locator + 20),
  ]);
  assert.match(
    await refusal(directoryOf(rangesOf(masked).ranges)),
    /needs a zip64 end record/u
  );
  const { ranges } = rangesOf(archiveOf(ENTRIES));
  assert.match(
    await refusal(
      Effect.gen(function* list() {
        const directory = yield* directoryOf(ranges);
        return yield* entriesAt(ranges, directory, directory.start + 1, 10);
      })
    ),
    /could not be read/u
  );
  assert.match(
    await refusal(
      Effect.gen(function* list() {
        const directory = yield* directoryOf(ranges);
        return yield* entriesAt(ranges, directory, directory.end + 1, 10);
      })
    ),
    /not inside/u
  );
});

test("a path the archive does not hold is none", async () => {
  const { ranges } = rangesOf(archiveOf(ENTRIES));
  const found = await run(
    Effect.gen(function* find() {
      const directory = yield* directoryOf(ranges);
      return yield* entryAt(ranges, directory, "Takeout/elsewhere.jpg");
    })
  );
  assert.ok(found._tag === "Success" && Option.isNone(found.success));
});

test("an entry with only its header offset in the zip64 field reads its sizes from the entry", async () => {
  const archive = archiveOf(ENTRIES, { offsetOnly: true });
  const { ranges } = rangesOf(archive);
  const found = await run(
    Effect.gen(function* find() {
      const directory = yield* directoryOf(ranges);
      const page = yield* entriesAt(ranges, directory, directory.start, 100);
      const [, entry] = page.entries;
      return entry === undefined
        ? undefined
        : { entry, start: yield* dataOf(ranges, entry), page };
    })
  );
  assert.ok(found._tag === "Success" && found.success !== undefined);
  const { entry, page, start } = found.success;
  assert.deepEqual(
    page.entries.map(({ size }) => size),
    [PHOTO.length, META.length, 5000]
  );
  assert.deepEqual(
    inflateRawSync(archive.subarray(start, start + entry.compressed)),
    META
  );
});

test("a zip64 field that lacks a value it is owed is refused, not read past", async () => {
  const archive = archiveOf(ENTRIES, { offsetOnly: true });
  // The first file's zip64 field says 8 bytes; cut its length to 4, so the offset is missing.
  const name = Buffer.from(ENTRIES[0]?.path ?? "", "utf-8");
  const field = archive.indexOf(
    Buffer.concat([name, Buffer.from([1, 0, 8, 0])]),
    archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
  );
  const broken = Buffer.from(archive);
  broken.writeUInt16LE(4, field + name.length + 2);
  assert.match(
    await refusal(
      Effect.gen(function* list() {
        const { ranges } = rangesOf(broken);
        const directory = yield* directoryOf(ranges);
        return yield* entriesAt(ranges, directory, directory.start, 100);
      })
    ),
    /central directory could not be read/u
  );
});

test("a zip64 field that claims more bytes than its extra field holds is read only inside it", async () => {
  const archive = archiveOf(ENTRIES, { offsetOnly: true });
  const name = Buffer.from(ENTRIES[0]?.path ?? "", "utf-8");
  const field = archive.indexOf(
    Buffer.concat([name, Buffer.from([1, 0, 8, 0])]),
    archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
  );
  const claiming = Buffer.from(archive);
  claiming.writeUInt16LE(0xff_ff, field + name.length + 2);
  const { ranges } = rangesOf(claiming);
  const listed = await run(
    Effect.gen(function* list() {
      const directory = yield* directoryOf(ranges);
      return yield* entriesAt(ranges, directory, directory.start, 100);
    })
  );
  assert.ok(listed._tag === "Success", JSON.stringify(listed));
  assert.equal(listed.success.entries[0]?.size, PHOTO.length);
});

test("a page reads about as much of the directory as the entries it asks for", async () => {
  const many = Array.from({ length: 3000 }, (_, index) => ({
    data: Buffer.from([index % 256]),
    path: `Takeout/Google Photos/Photos from 2023/IMG_${String(index).padStart(5, "0")}.jpg`,
  }));
  const { ranges, reads } = rangesOf(archiveOf(many));
  const listed = await run(
    Effect.gen(function* list() {
      const directory = yield* directoryOf(ranges);
      const before = reads.length;
      const page = yield* entriesAt(ranges, directory, directory.start, 10);
      return { page, read: reads.slice(before) };
    })
  );
  assert.ok(listed._tag === "Success");
  assert.equal(listed.success.page.entries.length, 10);
  assert.notEqual(listed.success.page.next, null);
  assert.ok(
    listed.success.read.every((each) => each.length <= 64 * 1024),
    JSON.stringify(listed.success.read)
  );
});

test("an entry longer than the first window is read by widening it", async () => {
  // The longest path a zip holds: its directory entry is just past the smallest window.
  const long = `Takeout/Google Photos/${"a".repeat(0xff_ff - 26)}.jpg`;
  const { ranges } = rangesOf(archiveOf([{ data: PHOTO, path: long }]));
  const listed = await run(
    Effect.gen(function* list() {
      const directory = yield* directoryOf(ranges);
      // The first page holds only its folder's record, and says where the file's starts.
      const folder = yield* entriesAt(ranges, directory, directory.start, 1);
      return yield* entriesAt(
        ranges,
        directory,
        folder.next ?? directory.end,
        1
      );
    })
  );
  assert.ok(listed._tag === "Success", JSON.stringify(listed).slice(0, 200));
  assert.equal(listed.success.entries[0]?.path.length, 0xff_ff);
});
