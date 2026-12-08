// A folder as a .tar.gz that depends on its contents alone: the same files give the same bytes,
// whenever and wherever they were written. Entries are in name order, with no time, no owner and
// modes reduced to 644 or 755, and the gzip header names no time and no system. A server that
// compares a bundle's checksum to the one it runs then restarts a worker only when its code
// changed. The system's tar cannot promise that on macOS: bsdtar has no flags for it.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

const BLOCK = 512;

interface Entry {
  readonly name: string;
  readonly directory: boolean;
  readonly mode: number;
  readonly body: Buffer;
}

/** Every file and folder under `root`, as tar names (`./dist/index.js`), in name order. */
const entriesOf = (root: string): Entry[] => {
  const found: Entry[] = [
    { body: Buffer.alloc(0), directory: true, mode: 0o755, name: "./" },
  ];
  const walk = (folder: string, prefix: string) => {
    const names = readdirSync(folder).toSorted();
    for (const each of names) {
      const full = path.join(folder, each);
      const info = statSync(full);
      const name = `${prefix}${each}`;
      if (info.isDirectory()) {
        found.push({
          body: Buffer.alloc(0),
          directory: true,
          mode: 0o755,
          name: `${name}/`,
        });
        walk(full, `${name}/`);
      } else if (info.isFile()) {
        found.push({
          body: readFileSync(full),
          directory: false,
          // Executable for anyone when it was executable for its owner, else read-only.
          mode: Math.floor(info.mode / 0o100) % 2 === 0 ? 0o644 : 0o755,
          name,
        });
      }
    }
  };
  walk(root, "./");
  return found;
};

/** A ustar header field holding a number in octal, ended by a NUL. */
const octal = (value: number, width: number) =>
  `${value.toString(8).padStart(width - 1, "0")}\0`;

const header = (entry: Entry): Buffer => {
  const block = Buffer.alloc(BLOCK);
  const name = Buffer.from(entry.name, "utf-8");
  let prefix = Buffer.alloc(0);
  let short = name;
  if (name.length > 100) {
    // ustar splits a long name at a slash: up to 155 bytes before it, 100 after.
    const cut = entry.name.lastIndexOf("/", entry.name.length - 2);
    prefix = Buffer.from(entry.name.slice(0, cut), "utf-8");
    short = Buffer.from(entry.name.slice(cut + 1), "utf-8");
    if (prefix.length > 155 || short.length > 100 || cut === -1) {
      throw new Error(`name too long for a ustar archive: ${entry.name}`);
    }
  }
  short.copy(block, 0);
  block.write(octal(entry.mode, 8), 100, "ascii");
  block.write(octal(0, 8), 108, "ascii");
  block.write(octal(0, 8), 116, "ascii");
  block.write(octal(entry.body.length, 12), 124, "ascii");
  block.write(octal(0, 12), 136, "ascii");
  // The checksum is computed with its own field as spaces.
  block.write(" ".repeat(8), 148, "ascii");
  block.write(entry.directory ? "5" : "0", 156, "ascii");
  block.write("ustar\u000000", 257, "ascii");
  prefix.copy(block, 345);
  let sum = 0;
  for (const byte of block) {
    sum += byte;
  }
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return block;
};

/** The folder as a reproducible .tar.gz. */
export const tarball = (root: string): Buffer => {
  const parts: Buffer[] = [];
  for (const entry of entriesOf(root)) {
    parts.push(header(entry));
    if (!entry.directory) {
      parts.push(entry.body);
      const rest = entry.body.length % BLOCK;
      if (rest !== 0) {
        parts.push(Buffer.alloc(BLOCK - rest));
      }
    }
  }
  // Two empty blocks end an archive.
  parts.push(Buffer.alloc(BLOCK * 2));
  const zipped = gzipSync(Buffer.concat(parts), { level: 9 });
  // The gzip header's operating system byte differs between builds of zlib: say "unknown".
  zipped[9] = 0xff;
  return zipped;
};
