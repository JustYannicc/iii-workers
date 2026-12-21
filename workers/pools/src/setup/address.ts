import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import path from "node:path";

import { Redacted } from "effect";

export const address = (file: string | undefined) => {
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
      stat.size > 8192
    ) {
      throw new Error("Private database file required");
    }
    const value = readFileSync(fd, "utf-8").trim();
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
  } finally {
    closeSync(fd);
  }
};
