import { createHash } from "node:crypto";
import { closeSync, openSync, readSync } from "node:fs";

export const MAX_INPUT_BYTES = 64 * 1024;

export const checkSize = (text: string, file: string) => {
  if (Buffer.byteLength(text) > MAX_INPUT_BYTES) {
    throw new Error(`${file} exceeds ${MAX_INPUT_BYTES} bytes`);
  }
};

// Read at most one byte beyond the limit, including when a file grows.
export const readInput = (url: URL) => {
  const buffer = Buffer.alloc(MAX_INPUT_BYTES + 1);
  const fd = openSync(url, "r");
  try {
    let size = 0;
    while (size < buffer.length) {
      const count = readSync(fd, buffer, size, buffer.length - size, null);
      if (count === 0) {
        return buffer.subarray(0, size);
      }
      size += count;
    }
    throw new Error(`${url.pathname} exceeds ${MAX_INPUT_BYTES} bytes`);
  } finally {
    closeSync(fd);
  }
};

/** Compare bytes before decoding, including any whitespace the renderer ignores. */
export const pinnedText = (
  folder: "logos" | "svgl",
  { file, blob }: { file: string; blob: string }
) => {
  const bytes = readInput(
    new URL(`../vendor/${folder}/${file}`, import.meta.url)
  );
  const id = createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
  if (id !== blob) {
    throw new Error(`${folder}/${file} differs from pinned blob ${blob}`);
  }
  return bytes.toString("utf-8");
};
