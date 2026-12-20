// An ONNX file's metadata_props (ModelProto field 14: key and value strings), read by walking the
// file's top-level protobuf fields and skipping over the graph, so a 300 MB model costs a few
// small reads. sherpa-onnx's Kokoro, Kitten and Piper exports name their speakers there.
import { open } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";

const METADATA_PROPS = 14;
const WIRE_VARINT = 0;
const WIRE_LENGTH = 2;
/** A metadata entry is a key and a value; anything bigger is not one this reader expects. */
const MAX_ENTRY = 1024 * 1024;
/** A varint byte holds 7 bits of the number; a byte of 128 or more says another follows. */
const SEVEN_BITS = 128;

interface Varint {
  readonly next: number;
  readonly value: number;
}

/** The varint at `at`, or none when the file ends inside it. */
const varint = async (
  file: FileHandle,
  at: number
): Promise<Varint | undefined> => {
  const buffer = Buffer.alloc(10);
  const { bytesRead } = await file.read(buffer, 0, 10, at);
  const last = buffer
    .subarray(0, bytesRead)
    .findIndex((byte) => byte < SEVEN_BITS);
  if (last === -1) {
    return;
  }
  let value = 0;
  let scale = 1;
  for (const byte of buffer.subarray(0, last + 1)) {
    value += (byte % SEVEN_BITS) * scale;
    scale *= SEVEN_BITS;
  }
  return { next: at + last + 1, value };
};

/** The key and value of one StringStringEntryProto. */
const entryOf = (bytes: Buffer): readonly [string, string] => {
  let key = "";
  let value = "";
  let at = 0;
  const read = () => {
    let result = 0;
    let scale = 1;
    for (;;) {
      const byte = bytes[at] ?? 0;
      at += 1;
      result += (byte % SEVEN_BITS) * scale;
      if (byte < SEVEN_BITS || at >= bytes.length) {
        return result;
      }
      scale *= SEVEN_BITS;
    }
  };
  while (at < bytes.length) {
    const field = Math.floor(read() / 8);
    const length = read();
    const text = bytes.subarray(at, at + length).toString("utf-8");
    at += length;
    if (field === 1) {
      key = text;
    } else if (field === 2) {
      value = text;
    }
  }
  return [key, value];
};

/**
 * Where the top-level field at `at` ends, after putting it in `found` when it is a metadata
 * entry; none when the file is not protobuf from there on.
 */
const fieldAt = async (
  file: FileHandle,
  at: number,
  found: Map<string, string>
): Promise<number | undefined> => {
  const tag = await varint(file, at);
  if (tag === undefined) {
    return;
  }
  const field = Math.floor(tag.value / 8);
  const wire = tag.value % 8;
  if (wire === WIRE_VARINT) {
    const skipped = await varint(file, tag.next);
    return skipped?.next;
  }
  if (wire !== WIRE_LENGTH) {
    return;
  }
  const length = await varint(file, tag.next);
  if (length === undefined) {
    return;
  }
  if (field === METADATA_PROPS && length.value <= MAX_ENTRY) {
    const bytes = Buffer.alloc(length.value);
    await file.read(bytes, 0, length.value, length.next);
    const [key, value] = entryOf(bytes);
    found.set(key, value);
  }
  return length.next + length.value;
};

/** Every top-level field from `at` on, one after the other. */
const fieldsFrom = async (
  file: FileHandle,
  at: number,
  size: number,
  found: Map<string, string>
): Promise<void> => {
  if (at >= size) {
    return;
  }
  const next = await fieldAt(file, at, found);
  if (next !== undefined) {
    await fieldsFrom(file, next, size, found);
  }
};

/** The metadata of the ONNX model at `path`; empty when it has none or is not one. */
export const onnxMetadata = async (
  path: string
): Promise<ReadonlyMap<string, string>> => {
  const found = new Map<string, string>();
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    await fieldsFrom(file, 0, size, found);
  } finally {
    await file.close();
  }
  return found;
};
