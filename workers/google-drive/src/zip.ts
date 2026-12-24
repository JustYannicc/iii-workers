// A zip's parts, read by its own list of them, and written again. Node's zlib does the work on
// threads of its own, so a large file holds up nothing else. Reading is strict: every part has its
// own bytes in the file and unpacks to exactly the size the list gives, or nothing is read at all,
// so a small file cannot claim to be small and unpack for minutes.
import { promisify } from "node:util";
import { crc32, deflateRaw, inflateRaw } from "node:zlib";

import { Effect } from "effect";

const inflate = promisify(inflateRaw);
const deflate = promisify(deflateRaw);

const LOCAL = 0x04_03_4b_50;
const LISTED = 0x02_01_4b_50;
const END = 0x06_05_4b_50;
const LOCAL_SIZE = 30;
const LISTED_SIZE = 46;
const END_SIZE = 22;
const LONGEST_COMMENT = 0xff_ff;
const STORED = 0;
const DEFLATED = 8;
/** 1 January 1980, the first day a zip can name: a part's own time says nothing here. */
const FIRST_DAY = 0x00_21;

export interface Part {
  readonly name: string;
  readonly bytes: Uint8Array;
}

/** One line of the list. */
interface Listed {
  readonly at: number;
  readonly checksum: number;
  readonly method: number;
  readonly name: string;
  readonly packed: number;
  readonly size: number;
}

class UnreadableError extends Error {
  override readonly name = "UnreadableError";
}
const must = (fine: boolean, what: string) => {
  if (!fine) {
    throw new UnreadableError(what);
  }
};

const endOf = (file: Buffer) => {
  const first = Math.max(0, file.length - END_SIZE - LONGEST_COMMENT);
  for (let at = file.length - END_SIZE; at >= first; at -= 1) {
    if (file.readUInt32LE(at) === END) {
      return at;
    }
  }
  throw new UnreadableError("no list of parts");
};

/** The list at the file's end. A zip too large for its plain form names no such list. */
const listOf = (file: Buffer): readonly Listed[] => {
  const end = endOf(file);
  const count = file.readUInt16LE(end + 10);
  let at = file.readUInt32LE(end + 16);
  const list: Listed[] = [];
  for (let n = 0; n < count; n += 1) {
    must(file.readUInt32LE(at) === LISTED, "a broken list");
    must(file.readUInt16LE(at + 8) % 2 === 0, "a part with a password");
    const name = at + LISTED_SIZE;
    const after = name + file.readUInt16LE(at + 28);
    list.push({
      at: file.readUInt32LE(at + 42),
      checksum: file.readUInt32LE(at + 16),
      method: file.readUInt16LE(at + 10),
      name: file.toString("utf-8", name, after),
      packed: file.readUInt32LE(at + 20),
      size: file.readUInt32LE(at + 24),
    });
    at = after + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
  }
  must(at === end, "more than its list");
  return list;
};

/** Each part's bytes as they are packed, once its own header was read. */
const packedOf = (file: Buffer, list: readonly Listed[]) => {
  let free = 0;
  return list
    .toSorted((a, b) => a.at - b.at)
    .map((listed) => {
      const { at, method, packed } = listed;
      must(at >= free, "two parts in one place");
      must(file.readUInt32LE(at) === LOCAL, "a part that is not there");
      must([DEFLATED, STORED].includes(method), "an unknown packing");
      const from =
        at +
        LOCAL_SIZE +
        file.readUInt16LE(at + 26) +
        file.readUInt16LE(at + 28);
      free = from + packed;
      must(free <= file.length, "a part that breaks off");
      return { data: file.subarray(from, free), listed };
    });
};

/**
 * Every part of a zip whose list `isWanted` accepts; undefined when it does not. Fails when the
 * file is not whole, or two parts share bytes.
 */
export const unzip = Effect.fn("google-drive.unzip")(function* unzip(
  file: Buffer,
  isWanted: (
    list: readonly { readonly name: string; readonly size: number }[]
  ) => boolean
) {
  const list = yield* Effect.try(() => listOf(file));
  if (!isWanted(list)) {
    return;
  }
  const parts: Part[] = [];
  for (const { data, listed } of yield* Effect.try(() =>
    packedOf(file, list)
  )) {
    // Past the size the list gives, zlib stops and fails.
    const bytes =
      listed.method === STORED
        ? data
        : yield* Effect.tryPromise(
            async () =>
              await inflate(data, {
                maxOutputLength: Math.max(1, listed.size),
              })
          );
    if (bytes.length !== listed.size || crc32(bytes) !== listed.checksum) {
      return yield* Effect.fail(new UnreadableError("a part that is damaged"));
    }
    parts.push({ bytes, name: listed.name });
  }
  return parts;
});

const headerOf = (
  { bytes, name }: Part,
  packed: Uint8Array,
  at: number | undefined
) => {
  const title = Buffer.from(name, "utf-8");
  const isListed = at !== undefined;
  const header = Buffer.alloc(isListed ? LISTED_SIZE : LOCAL_SIZE);
  header.writeUInt32LE(isListed ? LISTED : LOCAL, 0);
  // The list's lines begin with the version that wrote them, then hold what a part's header does.
  const from = isListed ? 6 : 4;
  if (isListed) {
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(at, 42);
  }
  header.writeUInt16LE(20, from);
  header.writeUInt16LE(DEFLATED, from + 4);
  header.writeUInt16LE(FIRST_DAY, from + 8);
  header.writeUInt32LE(crc32(bytes), from + 10);
  header.writeUInt32LE(packed.length, from + 14);
  header.writeUInt32LE(bytes.length, from + 18);
  header.writeUInt16LE(title.length, from + 22);
  return Buffer.concat([header, title]);
};

/** A new zip of exactly these parts. */
export const zip = Effect.fn("google-drive.zip")(function* zip(
  parts: readonly Part[]
) {
  const packed = yield* Effect.forEach(
    parts,
    (part) =>
      Effect.tryPromise(async () => ({
        data: await deflate(part.bytes),
        part,
      })),
    { concurrency: 4 }
  );
  const file: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const { data, part } of packed) {
    const header = headerOf(part, data, undefined);
    list.push(headerOf(part, data, at));
    file.push(header, data);
    at += header.length + data.length;
  }
  const lines = Buffer.concat(list);
  const end = Buffer.alloc(END_SIZE);
  end.writeUInt32LE(END, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(lines.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...file, lines, end]);
});
