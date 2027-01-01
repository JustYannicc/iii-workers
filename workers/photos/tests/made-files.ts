// Made-up picture files for the tests: no real picture, and nothing imported.

/** One part of a JPEG: its marker, its length and what it holds. */
export const part = (marker: number, body: Uint8Array | string) => {
  const held = Buffer.from(body);
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(held.length + 2, 2);
  return Buffer.concat([head, held]);
};

/** The parts of a JPEG in their order, with made-up data. `more` stands after the first one. */
export const jpegWith = ({
  height = 768,
  more = Buffer.alloc(0),
  scan = Buffer.from([7, 0xff, 0, 9, 0xff, 0xd0, 3]),
  width = 1024,
}: {
  readonly height?: number;
  readonly more?: Uint8Array;
  readonly scan?: Uint8Array;
  readonly width?: number;
} = {}) => {
  const frame = Buffer.from([8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
  frame.writeUInt16BE(height, 1);
  frame.writeUInt16BE(width, 3);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    part(0xe0, "JFIF\0\u0001\u0002\0\0\u0001\0\u0001\0\0"),
    more,
    part(0xdb, Buffer.alloc(65, 1)),
    part(0xc0, frame),
    part(0xc4, Buffer.alloc(20)),
    part(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    scan,
    Buffer.from([0xff, 0xd9]),
  ]);
};
