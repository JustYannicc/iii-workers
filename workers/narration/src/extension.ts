const EXTENSIONS: readonly (readonly [RegExp, string])[] = [
  [/mpeg|mp3/iu, "mp3"],
  [/wav/iu, "wav"],
  [/ogg|opus/iu, "ogg"],
  [/pcm|L16/iu, "pcm"],
];

/** The file name ending for a type the router answered with. */
export const extensionOf = (mime: string): string =>
  EXTENSIONS.find(([pattern]) => pattern.test(mime))?.[1] ?? "bin";
