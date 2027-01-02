// Shared by the Captures page and the warning sent after a save.
export const nearlyFull = (usedBytes: number, maxBytes: number) =>
  usedBytes * 10 >= maxBytes * 9;

export const storageAdvice =
  "Raise “Stored originals (MiB)” in Capture’s settings. Notes that don’t fit wait on your device until then.";
