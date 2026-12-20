/* oxlint-disable no-bitwise -- a binary format and a hash: their fields and arithmetic are bits. */
// Opus packets out of the WebM Edge sends: the codec's header (`OpusHead`, the track's
// CodecPrivate) and each block's frame, in order. Edge streams it live, so the Segment and its
// Clusters have unknown sizes; the reader enters every container it needs and skips the rest.

const SEGMENT = 0x18_53_80_67;
const TRACKS = 0x16_54_ae_6b;
const TRACK_ENTRY = 0xae;
const CODEC_PRIVATE = 0x63_a2;
const CLUSTER = 0x1f_43_b6_75;
const BLOCK_GROUP = 0xa0;
const BLOCK = 0xa1;
const SIMPLE_BLOCK = 0xa3;

/** Containers whose children are read; any other element is skipped whole. */
const CONTAINERS = new Set([
  SEGMENT,
  TRACKS,
  TRACK_ENTRY,
  CLUSTER,
  BLOCK_GROUP,
]);

export interface OpusStream {
  /** The `OpusHead` header, as Ogg Opus carries it in its first page. */
  readonly head: Uint8Array;
  readonly packets: readonly Uint8Array[];
}

export class NotWebmOpusError extends Error {
  override readonly name = "NotWebmOpusError";
}

/** An EBML variable-length integer at `at`: its value, its width, and whether it is all ones (unknown). */
const vint = (bytes: Uint8Array, at: number, keepMarker: boolean) => {
  const first = bytes[at];
  if (first === undefined || first === 0) {
    return;
  }
  const width = Math.clz32(first) - 23;
  if (at + width > bytes.length) {
    return;
  }
  let value = keepMarker ? first : first & (0xff >> width);
  let allOnes = value === (keepMarker ? first : 0xff >> width);
  for (let index = 1; index < width; index += 1) {
    const byte = bytes[at + index] ?? 0;
    value = value * 256 + byte;
    allOnes &&= byte === 0xff;
  }
  return { unknown: !keepMarker && allOnes, value, width };
};

const frameOf = (block: Uint8Array): Uint8Array => {
  const track = vint(block, 0, false);
  if (track === undefined) {
    throw new NotWebmOpusError("a block has no track number");
  }
  // Track number, a 16-bit timecode, then the flags; bits 1 and 2 of the flags say lacing.
  const flags = block[track.width + 2] ?? 0;
  if ((flags & 0b110) !== 0) {
    throw new NotWebmOpusError(
      "a block uses lacing, which this reader does not take"
    );
  }
  return block.subarray(track.width + 3);
};

/** The Opus stream inside a WebM file. Throws `NotWebmOpusError` when it is not one. */
export const readWebmOpus = (bytes: Uint8Array): OpusStream => {
  let head: Uint8Array | undefined;
  const packets: Uint8Array[] = [];
  let at = 0;
  while (at < bytes.length) {
    const id = vint(bytes, at, true);
    const size =
      id === undefined ? undefined : vint(bytes, at + id.width, false);
    if (id === undefined || size === undefined) {
      throw new NotWebmOpusError(`no element could be read at byte ${at}`);
    }
    const body = at + id.width + size.width;
    if (CONTAINERS.has(id.value)) {
      at = body;
      continue;
    }
    if (size.unknown) {
      throw new NotWebmOpusError(
        `an element of unknown size that holds no children at byte ${at}`
      );
    }
    const end = body + size.value;
    if (end > bytes.length) {
      // A stream cut short ends at its last whole element.
      break;
    }
    const content = bytes.subarray(body, end);
    if (id.value === CODEC_PRIVATE) {
      head = content;
    } else if (id.value === SIMPLE_BLOCK || id.value === BLOCK) {
      packets.push(frameOf(content));
    }
    at = end;
  }
  const magic =
    head === undefined
      ? ""
      : Buffer.from(head.subarray(0, 8)).toString("latin1");
  if (head === undefined || magic !== "OpusHead") {
    throw new NotWebmOpusError("the track carries no OpusHead");
  }
  return { head, packets };
};
