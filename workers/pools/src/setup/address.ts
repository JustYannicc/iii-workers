import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import path from "node:path";

import { Redacted, Schema } from "effect";

export const privateFile = (file: string | undefined, maxBytes: number) => {
  if (file === undefined || !path.isAbsolute(file)) {
    throw new Error("Missing database file");
  }
  const fd = openSync(
    file,
    constants.O_RDONLY + constants.O_NOFOLLOW + constants.O_NONBLOCK
  );
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.geteuid?.() ||
      stat.mode % 64 !== 0 ||
      stat.size > maxBytes
    ) {
      throw new Error("Private database file required");
    }
    return readFileSync(fd, "utf-8").trim();
  } finally {
    closeSync(fd);
  }
};

export const databaseAddress = (value: string) => {
  if (value !== value.trim() || value.length > 8192) {
    throw new Error("Invalid database address");
  }
  const url = new URL(value);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !url.hostname ||
    !url.username ||
    url.pathname.length < 2 ||
    [...url.searchParams.keys()].some((key) => key !== "sslmode") ||
    url.searchParams.getAll("sslmode").length > 1 ||
    (url.hostname !== "127.0.0.1" &&
      url.searchParams.get("sslmode") !== "verify-full")
  ) {
    throw new Error("Invalid database address");
  }
  return Redacted.make(value);
};

export const address = (file: string | undefined) =>
  databaseAddress(privateFile(file, 8192));

const decodeAccess = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ databaseUrl: Schema.String }))
);

export const accessAddress = (file: string | undefined) =>
  databaseAddress(decodeAccess(privateFile(file, 1_048_576)).databaseUrl);
