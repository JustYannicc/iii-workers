// Zip archives built in memory, shaped as Google Takeout writes them, for the reader's tests: each
// entry stored or deflated, names in UTF-8, and, with zip64, every size and offset in the zip64
// fields and records as an archive past 4 GB has them. The layout is PKWARE's APPNOTE.
import { crc32, deflateRawSync } from "node:zlib";

export interface ArchiveEntry {
  readonly path: string;
  readonly data: Buffer;
  readonly deflate?: boolean;
}

const MASKED32 = 0xff_ff_ff_ff;
const MASKED16 = 0xff_ff;
const UTF8 = 0x08_00;

const u16 = (value: number) => {
  const out = Buffer.alloc(2);
  out.writeUInt16LE(value);
  return out;
};
const u32 = (value: number) => {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(value);
  return out;
};
const u64 = (value: number) => {
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(BigInt(value));
  return out;
};

/** The zip64 field of a central entry: every value, the offset alone, or none. */
const centralZip64 = (
  wide: boolean,
  offsetOnly: boolean,
  values: {
    readonly size: number;
    readonly compressed: number;
    readonly offset: number;
  }
) => {
  if (wide) {
    return Buffer.concat([
      u16(1),
      u16(24),
      u64(values.size),
      u64(values.compressed),
      u64(values.offset),
    ]);
  }
  return offsetOnly
    ? Buffer.concat([u16(1), u16(8), u64(values.offset)])
    : Buffer.alloc(0);
};

/** A zip archive holding `entries`, a folder record before each folder's first file. */
export const archiveOf = (
  entries: readonly ArchiveEntry[],
  options: {
    readonly zip64?: boolean;
    /** Only each entry's header offset in its zip64 field, as past 4 GB of files before it. */
    readonly offsetOnly?: boolean;
    readonly comment?: string;
  } = {}
) => {
  const wide = options.zip64 === true;
  const offsetOnly = options.offsetOnly === true;
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  const folders = new Set<string>();
  const add = (path: string, data: Buffer, deflate: boolean) => {
    const stored = deflate ? deflateRawSync(data) : data;
    const name = Buffer.from(path, "utf-8");
    const sum = crc32(data);
    const zip64Local = wide
      ? Buffer.concat([u16(1), u16(16), u64(data.length), u64(stored.length)])
      : Buffer.alloc(0);
    const local = Buffer.concat([
      u32(0x04_03_4b_50),
      u16(wide ? 45 : 20),
      u16(UTF8),
      u16(deflate ? 8 : 0),
      u32(0),
      u32(sum),
      u32(wide ? MASKED32 : stored.length),
      u32(wide ? MASKED32 : data.length),
      u16(name.length),
      u16(zip64Local.length),
      name,
      zip64Local,
      stored,
    ]);
    const zip64Central = centralZip64(wide, offsetOnly, {
      compressed: stored.length,
      offset,
      size: data.length,
    });
    centrals.push(
      Buffer.concat([
        u32(0x02_01_4b_50),
        u16(wide ? 45 : 20),
        u16(wide ? 45 : 20),
        u16(UTF8),
        u16(deflate ? 8 : 0),
        u32(0),
        u32(sum),
        u32(wide ? MASKED32 : stored.length),
        u32(wide ? MASKED32 : data.length),
        u16(name.length),
        u16(zip64Central.length),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(wide || offsetOnly ? MASKED32 : offset),
        name,
        zip64Central,
      ])
    );
    locals.push(local);
    offset += local.length;
  };
  for (const entry of entries) {
    const folder = entry.path.slice(0, entry.path.lastIndexOf("/") + 1);
    if (folder !== "" && !folders.has(folder)) {
      folders.add(folder);
      add(folder, Buffer.alloc(0), false);
    }
    add(entry.path, entry.data, entry.deflate === true);
  }
  const directory = Buffer.concat(centrals);
  const comment = Buffer.from(options.comment ?? "", "utf-8");
  const count = centrals.length;
  const end64 = wide
    ? Buffer.concat([
        u32(0x06_06_4b_50),
        u64(44),
        u16(45),
        u16(45),
        u32(0),
        u32(0),
        u64(count),
        u64(count),
        u64(directory.length),
        u64(offset),
        Buffer.concat([
          u32(0x07_06_4b_50),
          u32(0),
          u64(offset + directory.length),
          u32(1),
        ]),
      ])
    : Buffer.alloc(0);
  const end = Buffer.concat([
    u32(0x06_05_4b_50),
    u16(0),
    u16(0),
    u16(wide ? MASKED16 : count),
    u16(wide ? MASKED16 : count),
    u32(wide ? MASKED32 : directory.length),
    u32(wide ? MASKED32 : offset),
    u16(comment.length),
    comment,
  ]);
  return Buffer.concat([...locals, directory, end64, end]);
};
