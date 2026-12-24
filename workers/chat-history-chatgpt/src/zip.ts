// Reads named files out of a zip archive, enough for an assistant's data export: stored and
// deflated entries, ZIP64 for archives past 4 GiB. No encryption, no multi-disk archives.
// Written here because Node has inflate but no zip reader, and an export is one file a person
// drops in a folder.
import { open } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";

const EOCD = 0x06_05_4b_50;
const EOCD64_LOCATOR = 0x07_06_4b_50;
const EOCD64 = 0x06_06_4b_50;
const CENTRAL = 0x02_01_4b_50;
const LOCAL = 0x04_03_4b_50;
const MAX_16 = 0xff_ff;
const MAX_32 = 0xff_ff_ff_ff;

/** At most this many entries: an export holds a few thousand files; more is not one. */
export const MAX_ENTRIES = 200_000;

/** The least a central directory entry takes: its fixed header, before name, extra and comment. */
const CENTRAL_ENTRY = 46;

/** The least a local entry header takes, before its name and extra field. */
const LOCAL_HEADER = 30;

/** Why, without the name of an entry: it can be the name of a file the person sent. */
export class ZipUnreadableError extends Error {
  override readonly name = "ZipUnreadableError";
}

interface Entry {
  readonly name: string;
  readonly method: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly localOffset: number;
}

const big = (value: bigint): number => {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ZipUnreadableError("an entry is too large");
  }
  return Number(value);
};

/** The sizes and offset a ZIP64 extra field holds, for the fields the header set to 0xFFFFFFFF. */
const zip64 = (
  extra: Buffer,
  entry: { size: number; compressedSize: number; localOffset: number }
) => {
  let at = 0;
  while (at + 4 <= extra.length) {
    const id = extra.readUInt16LE(at);
    const length = extra.readUInt16LE(at + 2);
    if (id === 1) {
      let field = at + 4;
      const take = () => {
        const value = big(extra.readBigUInt64LE(field));
        field += 8;
        return value;
      };
      // The fields are present only for those set to 0xFFFFFFFF, in this order (APPNOTE 4.5.3).
      const size = entry.size === MAX_32 ? take() : entry.size;
      const compressedSize =
        entry.compressedSize === MAX_32 ? take() : entry.compressedSize;
      const localOffset =
        entry.localOffset === MAX_32 ? take() : entry.localOffset;
      return { compressedSize, localOffset, size };
    }
    at += 4 + length;
  }
  return entry;
};

/**
 * The most a deflate stream of `size` bytes can take: stored blocks of at most 65,535 bytes,
 * each with a 5-byte header, and a little slack. The bytes read for an entry are bounded by
 * this, so by the size the caller allows, never by how large the archive is.
 */
const deflatedAtMost = (size: number): number =>
  size + Math.ceil(size / 65_535) * 5 + 1024;

/** Where the central directory is and how many entries it holds, ZIP64 included. */
const endRecord = async (
  tail: Buffer,
  end: number,
  read: (position: number, length: number) => Promise<Buffer>
) => {
  let count = tail.readUInt16LE(end + 10);
  let directorySize = tail.readUInt32LE(end + 12);
  let directoryOffset = tail.readUInt32LE(end + 16);
  const wide =
    count === MAX_16 || directorySize === MAX_32 || directoryOffset === MAX_32;
  if (wide && end >= 20 && tail.readUInt32LE(end - 20) === EOCD64_LOCATOR) {
    const record = await read(big(tail.readBigUInt64LE(end - 20 + 8)), 56);
    if (record.readUInt32LE(0) !== EOCD64) {
      throw new ZipUnreadableError("a broken ZIP64 end record");
    }
    count = big(record.readBigUInt64LE(32));
    directorySize = big(record.readBigUInt64LE(40));
    directoryOffset = big(record.readBigUInt64LE(48));
  }
  return { count, directoryOffset, directorySize };
};

/** The entries the central directory lists, each checked against the archive's real size. */
const entriesOf = (directory: Buffer, count: number, size: number): Entry[] => {
  const entries: Entry[] = [];
  let at = 0;
  for (let index = 0; index < count; index += 1) {
    if (
      at + CENTRAL_ENTRY > directory.length ||
      directory.readUInt32LE(at) !== CENTRAL
    ) {
      throw new ZipUnreadableError("a broken central directory");
    }
    const nameLength = directory.readUInt16LE(at + 28);
    const extraLength = directory.readUInt16LE(at + 30);
    const commentLength = directory.readUInt16LE(at + 32);
    const name = directory.toString("utf-8", at + 46, at + 46 + nameLength);
    const extra = directory.subarray(
      at + 46 + nameLength,
      at + 46 + nameLength + extraLength
    );
    const sizes = zip64(extra, {
      compressedSize: directory.readUInt32LE(at + 20),
      localOffset: directory.readUInt32LE(at + 42),
      size: directory.readUInt32LE(at + 24),
    });
    if (
      sizes.localOffset + LOCAL_HEADER > size ||
      sizes.compressedSize > size - sizes.localOffset
    ) {
      throw new ZipUnreadableError(
        "an entry is stated larger than the archive"
      );
    }
    entries.push({ method: directory.readUInt16LE(at + 10), name, ...sizes });
    at += CENTRAL_ENTRY + nameLength + extraLength + commentLength;
  }
  return entries;
};

/**
 * No two entries may share bytes: entries pointing at one deflated stream would inflate it over
 * and over (an overlapping zip bomb), each passing the checks on its own.
 */
const refuseOverlaps = (entries: readonly Entry[]) => {
  const ordered = entries.toSorted((a, b) => a.localOffset - b.localOffset);
  for (let index = 1; index < ordered.length; index += 1) {
    const before = ordered[index - 1];
    const entry = ordered[index];
    if (
      before !== undefined &&
      entry !== undefined &&
      before.localOffset + LOCAL_HEADER + before.compressedSize >
        entry.localOffset
    ) {
      throw new ZipUnreadableError("two entries of the archive overlap");
    }
  }
};

/**
 * Opens a zip and returns its entries and a reader for one entry's bytes. The reader inflates
 * the whole entry in memory.
 */
export const openZip = async (file: string) => {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    // Every length or offset the archive states is checked against the file's real size before
    // anything is allocated: a few kilobytes must not be able to ask for gigabytes.
    const read = async (position: number, length: number) => {
      if (position < 0 || length < 0 || position + length > size) {
        throw new ZipUnreadableError("the archive states a part past its end");
      }
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      if (bytesRead !== length) {
        throw new ZipUnreadableError("the archive ends early");
      }
      return buffer;
    };
    // The end record is in the last 64 KiB plus its own 22 bytes (its comment is at most 64 KiB).
    const tailLength = Math.min(size, MAX_16 + 22);
    const tail = await read(size - tailLength, tailLength);
    let end = -1;
    for (let at = tail.length - 22; at >= 0; at -= 1) {
      if (tail.readUInt32LE(at) === EOCD) {
        end = at;
        break;
      }
    }
    if (end < 0) {
      throw new ZipUnreadableError("not a zip archive");
    }
    const { count, directoryOffset, directorySize } = await endRecord(
      tail,
      end,
      read
    );
    if (
      count > MAX_ENTRIES ||
      count * CENTRAL_ENTRY > directorySize ||
      directoryOffset + directorySize > size
    ) {
      throw new ZipUnreadableError("the archive's directory does not fit it");
    }
    const entries = entriesOf(
      await read(directoryOffset, directorySize),
      count,
      size
    );
    refuseOverlaps(entries);
    const contents = async (
      entry: Entry,
      maxBytes: number
    ): Promise<Buffer> => {
      if (entry.size > maxBytes) {
        throw new ZipUnreadableError(
          "an entry is too large to read in one piece"
        );
      }
      const header = await read(entry.localOffset, 30);
      if (header.readUInt32LE(0) !== LOCAL) {
        throw new ZipUnreadableError("a broken entry header");
      }
      const start =
        entry.localOffset +
        30 +
        header.readUInt16LE(26) +
        header.readUInt16LE(28);
      if (entry.method === 0 && entry.compressedSize !== entry.size) {
        throw new ZipUnreadableError("an entry is not the size it states");
      }
      if (
        entry.method === 8 &&
        entry.compressedSize > deflatedAtMost(entry.size)
      ) {
        throw new ZipUnreadableError(
          "an entry is stated larger compressed than it can be"
        );
      }
      const raw = await read(start, entry.compressedSize);
      if (entry.method === 0) {
        return raw;
      }
      if (entry.method === 8) {
        // The stated size could lie: inflating stops at it (and at the limit), so an entry that
        // inflates past what it states (a zip bomb) is refused, never held in memory.
        try {
          const inflated = inflateRawSync(raw, {
            maxOutputLength: Math.max(1, Math.min(maxBytes, entry.size)),
          });
          if (inflated.length !== entry.size) {
            throw new ZipUnreadableError("an entry is not the size it states");
          }
          return inflated;
        } catch (error) {
          if (error instanceof ZipUnreadableError) {
            throw error;
          }
          throw new ZipUnreadableError(
            "an entry inflates past the size it states"
          );
        }
      }
      throw new ZipUnreadableError(
        `an entry compressed with method ${entry.method}`
      );
    };
    return {
      close: async () => {
        await handle.close();
      },
      names: entries.map((entry) => entry.name),
      /** One entry's bytes; an entry over `maxBytes` once inflated is refused. */
      read: async (name: string, maxBytes: number) => {
        const entry = entries.find((candidate) => candidate.name === name);
        if (entry === undefined) {
          throw new ZipUnreadableError("it has no such entry");
        }
        return await contents(entry, maxBytes);
      },
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
};
