// A zip rewritten in the form an export past 4 GB takes (PKWARE APPNOTE 4.3.14-4.3.16 and 4.5.3):
// every size and offset in its directory moved into a zip64 extra field, and a zip64 end record
// with its locator before the end record, whose fields are all ones. The files stay where they are.

const u16 = (value: number) => {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value, true);
  return out;
};
const u32 = (value: number) => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, true);
  return out;
};
const u64 = (value: number) => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(value), true);
  return out;
};
const join = (parts: readonly Uint8Array[]) => {
  const out = new Uint8Array(
    parts.reduce((sum, part) => sum + part.byteLength, 0)
  );
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
};

/** A zip without a comment, as fflate writes it, in zip64 form. */
export const toZip64 = (zip: Uint8Array): Uint8Array => {
  const data = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.byteLength - 22;
  const count = data.getUint16(end + 10, true);
  const directoryOffset = data.getUint32(end + 16, true);
  const directory: Uint8Array[] = [];
  let at = directoryOffset;
  for (let index = 0; index < count; index += 1) {
    const nameLength = data.getUint16(at + 28, true);
    const extraLength = data.getUint16(at + 30, true);
    const commentLength = data.getUint16(at + 32, true);
    const header = zip.slice(at, at + 46);
    const fields = new DataView(header.buffer);
    const packed = fields.getUint32(20, true);
    const size = fields.getUint32(24, true);
    const local = fields.getUint32(42, true);
    for (const field of [20, 24, 42]) {
      fields.setUint32(field, 0xff_ff_ff_ff, true);
    }
    const extra = join([u16(1), u16(24), u64(size), u64(packed), u64(local)]);
    fields.setUint16(30, extraLength + extra.byteLength, true);
    const name = zip.subarray(at + 46, at + 46 + nameLength);
    const rest = zip.subarray(
      at + 46 + nameLength,
      at + 46 + nameLength + extraLength + commentLength
    );
    directory.push(header, name, extra, rest);
    at += 46 + nameLength + extraLength + commentLength;
  }
  const files = zip.subarray(0, directoryOffset);
  const central = join(directory);
  const record = join([
    u32(0x06_06_4b_50),
    u64(44),
    u16(45),
    u16(45),
    u32(0),
    u32(0),
    u64(count),
    u64(count),
    u64(central.byteLength),
    u64(directoryOffset),
  ]);
  const locator = join([
    u32(0x07_06_4b_50),
    u32(0),
    u64(directoryOffset + central.byteLength),
    u32(1),
  ]);
  const last = join([
    u32(0x06_05_4b_50),
    u16(0),
    u16(0),
    u16(0xff_ff),
    u16(0xff_ff),
    u32(0xff_ff_ff_ff),
    u32(0xff_ff_ff_ff),
    u16(0),
  ]);
  return join([files, central, record, locator, last]);
};
