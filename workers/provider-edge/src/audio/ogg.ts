/* oxlint-disable no-bitwise -- a binary format and a hash: their fields and arithmetic are bits. */
// Ogg Opus (RFC 7845) from Opus packets: the OpusHead page, an OpusTags page, then the audio,
// each page's granule position the 48 kHz samples decoded by the end of it. Also how many samples
// a packet holds, read from its first byte (RFC 6716, section 3.1).

/** Samples at 48 kHz in one frame, by the TOC byte's configuration number (0 to 31). */
const frameSamples = (config: number) => {
  if (config < 12) {
    return [480, 960, 1920, 2880][config % 4] ?? 0;
  }
  if (config < 16) {
    return config % 2 === 0 ? 480 : 960;
  }
  return [120, 240, 480, 960][config % 4] ?? 0;
};

/** Frames in a packet by its TOC code: one, two (codes 1 and 2), or the count byte's low six bits. */
const framesIn = (code: number, count: number) => {
  if (code === 0) {
    return 1;
  }
  return code === 3 ? count & 0x3f : 2;
};

/** Samples at 48 kHz in one Opus packet. */
export const packetSamples = (packet: Uint8Array): number => {
  const [toc, count = 0] = packet;
  if (toc === undefined) {
    return 0;
  }
  return frameSamples(toc >> 3) * framesIn(toc & 0b11, count);
};

/** The pre-skip an OpusHead declares: samples at the start that play as nothing. */
export const preSkipOf = (head: Uint8Array) =>
  (head[10] ?? 0) + (head[11] ?? 0) * 256;

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let crc = index << 24;
  for (let bit = 0; bit < 8; bit += 1) {
    crc = crc & 0x80_00_00_00 ? (crc << 1) ^ 0x04_c1_1d_b7 : crc << 1;
  }
  return crc >>> 0;
});

const crc32 = (bytes: Uint8Array) => {
  let crc = 0;
  for (const byte of bytes) {
    crc = ((crc << 8) ^ (CRC_TABLE[((crc >>> 24) ^ byte) & 0xff] ?? 0)) >>> 0;
  }
  return crc;
};

const FIRST = 0x02;
const LAST = 0x04;
const MAX_SEGMENTS = 255;

const lacing = (packet: Uint8Array) => {
  const values = Array.from(
    { length: Math.floor(packet.length / 255) },
    () => 255
  );
  values.push(packet.length % 255);
  return values;
};

const page = (
  packets: readonly Uint8Array[],
  granule: bigint,
  serial: number,
  sequence: number,
  flags: number
) => {
  const segments = packets.flatMap(lacing);
  const body = packets.reduce((sum, packet) => sum + packet.length, 0);
  const bytes = new Uint8Array(27 + segments.length + body);
  const view = new DataView(bytes.buffer);
  bytes.set([0x4f, 0x67, 0x67, 0x53, 0, flags]);
  view.setBigInt64(6, granule, true);
  view.setUint32(14, serial, true);
  view.setUint32(18, sequence, true);
  bytes[26] = segments.length;
  bytes.set(segments, 27);
  let at = 27 + segments.length;
  for (const packet of packets) {
    bytes.set(packet, at);
    at += packet.length;
  }
  view.setUint32(22, crc32(bytes), true);
  return bytes;
};

const tags = () => {
  const vendor = new TextEncoder().encode("provider-edge");
  const bytes = new Uint8Array(8 + 4 + vendor.length + 4);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("OpusTags"));
  view.setUint32(8, vendor.length, true);
  bytes.set(vendor, 12);
  view.setUint32(12 + vendor.length, 0, true);
  return bytes;
};

/** An Ogg Opus file of `packets` under `head`; `serial` names the stream. */
export const writeOggOpus = (
  head: Uint8Array,
  packets: readonly Uint8Array[],
  serial: number
): Uint8Array => {
  const pages = [
    page([head], 0n, serial, 0, FIRST),
    page([tags()], 0n, serial, 1, 0),
  ];
  let granule = 0n;
  let pending: Uint8Array[] = [];
  let segments = 0;
  const flush = (last: boolean) => {
    pages.push(page(pending, granule, serial, pages.length, last ? LAST : 0));
    pending = [];
    segments = 0;
  };
  for (const packet of packets) {
    const needed = lacing(packet).length;
    if (segments + needed > MAX_SEGMENTS) {
      flush(false);
    }
    pending.push(packet);
    segments += needed;
    granule += BigInt(packetSamples(packet));
  }
  flush(true);
  const total = pages.reduce((sum, one) => sum + one.length, 0);
  const file = new Uint8Array(total);
  let at = 0;
  for (const one of pages) {
    file.set(one, at);
    at += one.length;
  }
  return file;
};
