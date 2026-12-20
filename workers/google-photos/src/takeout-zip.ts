// A zip archive read in byte ranges, so a Takeout part of any size (up to 50 GB) is listed and one
// entry found without downloading the rest: the end record at the file's end (zip64 past 4 GB or
// 65,535 entries), the central directory a page at a time, and an entry's own header to find
// where its data starts. The format is PKWARE's APPNOTE
// (https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT).
import { Effect, Option } from "effect";

import { UnreadableArchive } from "./unreadable-archive.ts";

/** How an archive is read: its size, and any span of its bytes. */
export interface Ranges<E, R = never> {
  readonly size: number;
  readonly read: (
    offset: number,
    length: number
  ) => Effect.Effect<Uint8Array, E | UnreadableArchive, R>;
}

/** Where the central directory is. */
export interface Directory {
  readonly start: number;
  readonly end: number;
}

/** One file in the archive, as the central directory describes it. */
export interface Entry {
  readonly path: string;
  /** 0 stored, 8 deflated; anything else is not read. */
  readonly method: number;
  readonly encrypted: boolean;
  readonly crc32: number;
  readonly compressed: number;
  readonly size: number;
  /** Where its own header (the one before its data) starts. */
  readonly headerAt: number;
}

const END = 0x06_05_4b_50;
const LOCATOR = 0x07_06_4b_50;
const END64 = 0x06_06_4b_50;
const CENTRAL = 0x02_01_4b_50;
const LOCAL = 0x04_03_4b_50;
const END_LENGTH = 22;
const LOCATOR_LENGTH = 20;
const CENTRAL_LENGTH = 46;
const LOCAL_LENGTH = 30;
const MOST_COMMENT = 0xff_ff;
const MASKED32 = 0xff_ff_ff_ff;
/** One read of the directory: under connect's answer limit once base64-encoded. */
export const PAGE_BYTES = 4 * 1024 * 1024;
/** A directory entry of a Takeout file is about this long, path included; a page reads this per entry asked for. */
const BYTES_PER_ENTRY = 256;
const SMALLEST_WINDOW = 64 * 1024;

const broken = (reason: string) => new UnreadableArchive({ reason });

const u16 = (bytes: Uint8Array, at: number) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(
    at,
    true
  );
const u32 = (bytes: Uint8Array, at: number) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(
    at,
    true
  );
/** A 64-bit field as a number; past 2^53 it is no offset this reader can use (NaN). */
const u64 = (bytes: Uint8Array, at: number) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const value =
    view.getUint32(at + 4, true) * 2 ** 32 + view.getUint32(at, true);
  return Number.isSafeInteger(value) ? value : Number.NaN;
};

const NAMES = new TextDecoder("utf-8");

/** The central directory's span, from the end record (and the zip64 one when there is one). */
export const directoryOf = <E, R>(archive: Ranges<E, R>) =>
  Effect.gen(function* directory() {
    if (archive.size < END_LENGTH) {
      return yield* broken("it is too short to be a zip archive");
    }
    const length = Math.min(
      archive.size,
      END_LENGTH + MOST_COMMENT + LOCATOR_LENGTH
    );
    const tail = yield* archive.read(archive.size - length, length);
    // The last end record whose comment runs exactly to the end of the file.
    const at = tail
      .subarray(0, tail.length - END_LENGTH + 1)
      .findLastIndex(
        (_, index) =>
          u32(tail, index) === END &&
          index + END_LENGTH + u16(tail, index + 20) === tail.length
      );
    if (at === -1) {
      return yield* broken("it has no end record, so it is not a zip archive");
    }
    const locator = at - LOCATOR_LENGTH;
    if (locator >= 0 && u32(tail, locator) === LOCATOR) {
      const recordAt = u64(tail, locator + 8);
      if (!(recordAt + 56 <= archive.size)) {
        return yield* broken("its zip64 end record is outside the file");
      }
      const record = yield* archive.read(recordAt, 56);
      if (u32(record, 0) !== END64) {
        return yield* broken("its zip64 end record is missing");
      }
      return yield* spanOf(archive, u64(record, 48), u64(record, 40));
    }
    if (u32(tail, at + 12) === MASKED32 || u32(tail, at + 16) === MASKED32) {
      return yield* broken("it needs a zip64 end record and has none");
    }
    return yield* spanOf(archive, u32(tail, at + 16), u32(tail, at + 12));
  });

const spanOf = <E, R>(archive: Ranges<E, R>, start: number, size: number) =>
  start + size <= archive.size
    ? Effect.succeed<Directory>({ end: start + size, start })
    : Effect.fail(broken("its central directory is outside the file"));

/** Where the zip64 field (id 1) of an extra field is, and its length; none when there is none. */
const zip64Field = (
  bytes: Uint8Array,
  extra: { readonly from: number; readonly to: number }
) => {
  let at = extra.from;
  while (at + 4 <= extra.to) {
    if (u16(bytes, at) === 1) {
      return Option.some({ at: at + 4, length: u16(bytes, at + 2) });
    }
    at += 4 + u16(bytes, at + 2);
  }
  return Option.none<{ readonly at: number; readonly length: number }>();
};

/** An entry's sizes and offset, its masked ones read from the zip64 field, in APPNOTE's order. */
const widened = (
  bytes: Uint8Array,
  extra: { readonly from: number; readonly to: number },
  masked: {
    readonly size: number;
    readonly compressed: number;
    readonly headerAt: number;
  }
) => {
  const found = zip64Field(bytes, extra);
  if (Option.isNone(found)) {
    return masked;
  }
  const field = found.value;
  // Only the 8-byte values that lie inside the extra field; one it lacks is NaN, and refused.
  const values = Array.from(
    { length: Math.floor(Math.min(field.length, extra.to - field.at) / 8) },
    (_, index) => u64(bytes, field.at + index * 8)
  );
  const order = [masked.size, masked.compressed, masked.headerAt].map(
    (value) => value === MASKED32
  );
  const taken = (position: number) =>
    values[order.slice(0, position).filter(Boolean).length] ?? Number.NaN;
  return {
    compressed: order[1] === true ? taken(1) : masked.compressed,
    headerAt: order[2] === true ? taken(2) : masked.headerAt,
    size: order[0] === true ? taken(0) : masked.size,
  };
};

/** The entries in one page of the directory, and how many of its bytes they took. */
const parsePage = (page: Uint8Array, limit: number) => {
  const entries: Entry[] = [];
  let at = 0;
  while (entries.length < limit && at + CENTRAL_LENGTH <= page.length) {
    if (u32(page, at) !== CENTRAL) {
      return { at, entries, wrong: true };
    }
    const nameLength = u16(page, at + 28);
    const extraLength = u16(page, at + 30);
    const total =
      CENTRAL_LENGTH + nameLength + extraLength + u16(page, at + 32);
    if (at + total > page.length) {
      break;
    }
    const path = NAMES.decode(page.subarray(at + 46, at + 46 + nameLength));
    const { compressed, headerAt, size } = widened(
      page,
      { from: at + 46 + nameLength, to: at + 46 + nameLength + extraLength },
      {
        compressed: u32(page, at + 20),
        headerAt: u32(page, at + 42),
        size: u32(page, at + 24),
      }
    );
    // A size or an offset the zip64 field could not give is no entry this reader can use.
    if (![compressed, headerAt, size].every(Number.isSafeInteger)) {
      return { at, entries, wrong: true };
    }
    // A folder is no file of its own.
    if (!path.endsWith("/")) {
      entries.push({
        compressed,
        crc32: u32(page, at + 16),
        // Bit 0 of the flags: the entry is encrypted.
        encrypted: u16(page, at + 8) % 2 === 1,
        headerAt,
        method: u16(page, at + 10),
        path,
        size,
      });
    }
    at += total;
  }
  return { at, entries, wrong: false };
};

/** One page of the directory, and where the next starts: null at the directory's end. */
export interface Page {
  readonly entries: readonly Entry[];
  readonly next: number | null;
}

/** Up to `limit` entries of the directory from `from` (its start, or a `next` before). */
export const entriesAt = <E, R>(
  archive: Ranges<E, R>,
  directory: Directory,
  from: number,
  limit: number
): Effect.Effect<Page, E | UnreadableArchive, R> =>
  Effect.gen(function* entries() {
    if (from < directory.start || from > directory.end) {
      return yield* broken("the cursor is not inside this archive's directory");
    }
    if (from === directory.end) {
      return { entries: [], next: null };
    }
    // A window sized to the page asked for, wider only when not one entry fits in it.
    const left = directory.end - from;
    const window = Math.min(
      left,
      PAGE_BYTES,
      Math.max(SMALLEST_WINDOW, limit * BYTES_PER_ENTRY)
    );
    const first = parsePage(yield* archive.read(from, window), limit);
    const parsed =
      first.at === 0 && !first.wrong && window < Math.min(left, PAGE_BYTES)
        ? parsePage(
            yield* archive.read(from, Math.min(left, PAGE_BYTES)),
            limit
          )
        : first;
    if (parsed.wrong || parsed.at === 0) {
      return yield* broken("its central directory could not be read");
    }
    const next = from + parsed.at;
    return {
      entries: parsed.entries,
      next: next < directory.end ? next : null,
    };
  });

/** The entry at `path`, read page by page; none when the archive has none. */
export const entryAt = <E, R>(
  archive: Ranges<E, R>,
  directory: Directory,
  path: string
) =>
  Effect.gen(function* find() {
    let from: number | null = directory.start;
    while (from !== null) {
      const page: Page = yield* entriesAt(
        archive,
        directory,
        from,
        Number.POSITIVE_INFINITY
      );
      const found = page.entries.find((entry) => entry.path === path);
      if (found !== undefined) {
        return Option.some(found);
      }
      from = page.next;
    }
    return Option.none<Entry>();
  });

/** Where an entry's data starts, read from its own header. */
export const dataOf = <E, R>(archive: Ranges<E, R>, entry: Entry) =>
  Effect.gen(function* data() {
    if (!(entry.headerAt + LOCAL_LENGTH <= archive.size)) {
      return yield* broken("an entry's header is outside the file");
    }
    const header = yield* archive.read(entry.headerAt, LOCAL_LENGTH);
    if (u32(header, 0) !== LOCAL) {
      return yield* broken("an entry's header is missing");
    }
    const start =
      entry.headerAt + LOCAL_LENGTH + u16(header, 26) + u16(header, 28);
    if (!(start + entry.compressed <= archive.size)) {
      return yield* broken("an entry's data runs past the file's end");
    }
    return start;
  });
