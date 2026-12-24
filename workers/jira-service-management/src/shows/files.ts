// A file as the line says it: its name, kind, size and a mark of what is in it.
import { createHash } from "node:crypto";

import { textAt, whole } from "atlassian";
import type { Show } from "atlassian";
import type { Schema } from "effect";

import { eachOf, hasOnly, isRecord } from "./parts.ts";

/** Enough of a file's fingerprint to tell it from another of the same name and size. */
const MARK_OF_A_FILE = 12;

const fileSaid = (file: Schema.Json) => {
  const name = textAt(file, "name");
  const base64 = textAt(file, "base64");
  const type = textAt(file, "content_type");
  if (
    !isRecord(file) ||
    !hasOnly(file, ["base64", "content_type", "name"]) ||
    name === undefined ||
    base64 === undefined ||
    type === undefined
  ) {
    return;
  }
  const mark = createHash("sha256").update(base64).digest("hex");
  return `${whole(name)} (${whole(type)}, ${Buffer.byteLength(base64, "base64")} bytes, content ${mark.slice(0, MARK_OF_A_FILE)})`;
};

export const files: Show = (value) => eachOf(value, fileSaid)?.join(", ");
