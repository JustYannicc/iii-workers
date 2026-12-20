import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/** Compare bytes before decoding, including any whitespace the renderer ignores. */
export const pinnedText = (
  folder: string,
  { file, blob }: { file: string; blob: string }
) => {
  const bytes = readFileSync(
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
