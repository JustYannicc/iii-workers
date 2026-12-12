// A zip's central directory, read through ranges of the object: where each file sits and how it
// is packed, so one small file (an ECG) is read out of a 4 GB export without streaming what comes
// before it. Zip64 is read too, since an export past 4 GB is written with it (PKWARE APPNOTE 4.3).
import { Effect } from "effect";
import { inflateSync } from "fflate";
import type { IIIWorker } from "iii-effect";

import { ExportUnreadable } from "./failures/export-unreadable.ts";

/** `length` bytes of the object from `offset`. */
export type ReadRange = (
  offset: number,
  length: number
) => Effect.Effect<Uint8Array, ExportUnreadable, IIIWorker>;

export interface ZipEntry {
  readonly name: string;
  /** 0 stored, 8 deflate. */
  readonly method: number;
  readonly packedSize: number;
  readonly size: number;
  readonly localOffset: number;
}

const EOCD = 0x06_05_4b_50;
const ZIP64_LOCATOR = 0x07_06_4b_50;
const ZIP64_EOCD = 0x06_06_4b_50;
const CENTRAL = 0x02_01_4b_50;
const LOCAL = 0x04_03_4b_50;
const EOCD_LENGTH = 22;
const LOCATOR_LENGTH = 20;
const ZIP64_EOCD_LENGTH = 56;
const CENTRAL_LENGTH = 46;
const LOCAL_LENGTH = 30;
const MAX_COMMENT = 0xff_ff;
const ZIP64_EXTRA = 0x00_01;
const ALL_16 = 0xff_ff;
const ALL_32 = 0xff_ff_ff_ff;

/**
 * The most central directory read: about 80,000 files. An export's, with a decade of routes and
 * ECGs, has a few thousand.
 */
export const MAX_DIRECTORY = 8 * 1024 * 1024;
/** The most one file read out of the zip may be, packed or not: an ECG is a few hundred KiB. */
export const MAX_ENTRY = 16 * 1024 * 1024;

const unreadable = (reason: string) => new ExportUnreadable({ reason });
const notAZip = () =>
  unreadable(
    "The object is not a zip: give the export.zip the Health app made."
  );

const view = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** A 64-bit size or offset, or NaN past what a number holds exactly. */
const u64 = (data: DataView, at: number): number => {
  const value = data.getBigUint64(at, true);
  return value > BigInt(Number.MAX_SAFE_INTEGER) ? Number.NaN : Number(value);
};

/** Where the end record starts in the tail, searching back past any comment. */
const endRecordIn = (tail: Uint8Array): number | undefined => {
  const data = view(tail);
  for (let at = tail.byteLength - EOCD_LENGTH; at >= 0; at -= 1) {
    if (
      data.getUint32(at, true) === EOCD &&
      at + EOCD_LENGTH + data.getUint16(at + 20, true) <= tail.byteLength
    ) {
      return at;
    }
  }
  return undefined;
};

/** The zip64 values of an entry whose 32-bit fields are all ones, from its extra field. */
const zip64Values = (
  data: DataView,
  from: number,
  to: number,
  entry: { size: number; packedSize: number; localOffset: number }
) => {
  let at = from;
  while (at + 4 <= to) {
    const id = data.getUint16(at, true);
    const length = data.getUint16(at + 2, true);
    if (id === ZIP64_EXTRA) {
      let field = at + 4;
      const end = Math.min(to, field + length);
      for (const name of ["size", "packedSize", "localOffset"] as const) {
        if (entry[name] === ALL_32 && field + 8 <= end) {
          entry[name] = u64(data, field);
          field += 8;
        }
      }
    }
    at += 4 + length;
  }
};

const decoder = new TextDecoder();

/** The entries of a central directory `keep` names, as far as it parses. */
export const parseDirectory = (
  bytes: Uint8Array,
  keep: (name: string) => boolean = () => true
): ZipEntry[] => {
  const data = view(bytes);
  const entries: ZipEntry[] = [];
  let at = 0;
  while (
    at + CENTRAL_LENGTH <= bytes.byteLength &&
    data.getUint32(at, true) === CENTRAL
  ) {
    const nameLength = data.getUint16(at + 28, true);
    const extraLength = data.getUint16(at + 30, true);
    const commentLength = data.getUint16(at + 32, true);
    const nameEnd = at + CENTRAL_LENGTH + nameLength;
    const entry = {
      localOffset: data.getUint32(at + 42, true),
      packedSize: data.getUint32(at + 20, true),
      size: data.getUint32(at + 24, true),
    };
    zip64Values(
      data,
      nameEnd,
      Math.min(bytes.byteLength, nameEnd + extraLength),
      entry
    );
    const name = decoder.decode(bytes.subarray(at + CENTRAL_LENGTH, nameEnd));
    if (keep(name)) {
      entries.push({ ...entry, method: data.getUint16(at + 10, true), name });
    }
    at = nameEnd + extraLength + commentLength;
  }
  return entries;
};

/** The files of the zip `keep` names, from its central directory. */
export const readDirectory = (
  read: ReadRange,
  size: number,
  keep?: (name: string) => boolean
) =>
  Effect.gen(function* readingDirectory() {
    const tailLength = Math.min(
      size,
      EOCD_LENGTH + MAX_COMMENT + LOCATOR_LENGTH
    );
    const tail = yield* read(size - tailLength, tailLength);
    const end = endRecordIn(tail);
    if (end === undefined) {
      return yield* notAZip();
    }
    const data = view(tail);
    let length = data.getUint32(end + 12, true);
    let offset = data.getUint32(end + 16, true);
    if (
      data.getUint16(end + 10, true) === ALL_16 ||
      length === ALL_32 ||
      offset === ALL_32
    ) {
      const locator = end - LOCATOR_LENGTH;
      if (locator < 0 || data.getUint32(locator, true) !== ZIP64_LOCATOR) {
        return yield* notAZip();
      }
      const at = u64(data, locator + 8);
      if (!(at + ZIP64_EOCD_LENGTH <= size)) {
        return yield* notAZip();
      }
      const record = view(yield* read(at, ZIP64_EOCD_LENGTH));
      if (record.getUint32(0, true) !== ZIP64_EOCD) {
        return yield* notAZip();
      }
      length = u64(record, 40);
      offset = u64(record, 48);
    }
    if (!(offset + length <= size)) {
      return yield* notAZip();
    }
    if (length > MAX_DIRECTORY) {
      return yield* unreadable(
        `The zip's directory is larger than ${MAX_DIRECTORY} bytes, about 80,000 files; an export's has a few thousand.`
      );
    }
    return parseDirectory(yield* read(offset, length), keep);
  });

/** One file's bytes, unpacked, with at most MAX_ENTRY read or inflated. */
export const readEntry = (read: ReadRange, entry: ZipEntry) =>
  Effect.gen(function* readingEntry() {
    if (entry.size > MAX_ENTRY || entry.packedSize > MAX_ENTRY) {
      return yield* unreadable(
        `That file in the zip is larger than ${MAX_ENTRY} bytes; an ECG is a few hundred KiB.`
      );
    }
    const header = view(yield* read(entry.localOffset, LOCAL_LENGTH));
    if (
      header.byteLength < LOCAL_LENGTH ||
      header.getUint32(0, true) !== LOCAL
    ) {
      return yield* unreadable("The zip's directory points at no file.");
    }
    const start =
      entry.localOffset +
      LOCAL_LENGTH +
      header.getUint16(26, true) +
      header.getUint16(28, true);
    const packed = yield* read(start, entry.packedSize);
    if (entry.method === 0) {
      return packed;
    }
    if (entry.method !== 8) {
      return yield* unreadable(
        "That file in the zip is packed in a way other than deflate."
      );
    }
    // A buffer of the declared size: fflate stops there, whatever the data would inflate to.
    return yield* Effect.try({
      catch: () => unreadable("That file in the zip is broken."),
      try: () => inflateSync(packed, { out: new Uint8Array(entry.size) }),
    });
  });
