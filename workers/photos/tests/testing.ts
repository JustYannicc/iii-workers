// For the tests of this worker and of a library behind it: a made-up JPEG, and a stand-in for iii's
// image-resize. Nothing here is a real picture.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { resizeImage } from "iii-effect-adapters/image-resize";

import { jpegWith, part } from "./made-files.ts";

export { jpegWith as madeJpeg, part as segment } from "./made-files.ts";

/** What a photo's file can carry beside the picture, each in the part of a JPEG it stands in. */
export const CARRIED = {
  EXIF: part(0xe1, "Exif\0\0made up"),
  IPTC: part(0xed, "Photoshop 3.0\0made up"),
  XMP: part(0xe1, "http://ns.adobe.com/xap/1.0/\0<x/>"),
  comment: part(0xfe, "made up"),
} as const;

/** A picture as `photos::view` answers it. */
export const pictureOf = (bytes: Buffer) => ({
  content: [
    {
      data: bytes.toString("base64"),
      mime: "image/jpeg" as const,
      type: "image" as const,
    },
  ] as const,
});

/** A stand-in for iii's image-resize that answers `answer` for any picture, and notes what it got. */
export const imageResize = (answer: Buffer = jpegWith()) => {
  const asked: {
    readonly bytes: Buffer;
    readonly metadata: typeof resizeImage.input.Type.metadata;
  }[] = [];
  const worker = implement(resizeImage, (input) =>
    Effect.promise(async () => {
      const bytes = await input.input_channel.bytes();
      asked.push({ bytes, metadata: input.metadata });
      await input.output_channel.write(answer);
      await input.output_channel.close();
      return { format: "jpeg" as const, height: 768, width: 1024 };
    })
  );
  return { asked, worker };
};

/** What a caller reads of an answer, for a comparison. */
export const bytesOf = (shown: {
  readonly content: readonly [{ readonly data: string }];
}) => Buffer.from(shown.content[0].data, "base64");
