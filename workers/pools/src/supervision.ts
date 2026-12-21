import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import path from "node:path";

import { Schema } from "effect";

const positive = Schema.Int.check(Schema.isGreaterThan(0));
const decode = Schema.decodeUnknownSync(
  Schema.Struct({
    version: Schema.Literal(1),
    runSequence: positive,
    launchOrdinal: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    previous: Schema.NullOr(
      Schema.Struct({
        owner: Schema.String.check(Schema.isUUID(4), Schema.isLowercased()),
        generation: positive.check(Schema.isLessThan(Number.MAX_SAFE_INTEGER)),
      })
    ),
  }),
  { onExcessProperty: "error" }
);

const invalid = () => new Error("Invalid managed supervision file");

const read = (file: string) => {
  if (!path.isAbsolute(file)) {
    throw invalid();
  }
  const fd = openSync(
    file,
    constants.O_RDONLY + constants.O_NOFOLLOW + constants.O_NONBLOCK
  );
  try {
    const info = fstatSync(fd);
    if (
      !info.isFile() ||
      info.uid !== process.geteuid?.() ||
      info.nlink !== 1 ||
      info.mode % 4096 !== 0o400 ||
      info.size > 4096
    ) {
      throw invalid();
    }
    const text = readFileSync(fd, "utf-8");
    const value: unknown = JSON.parse(text);
    // The launcher writes whitespace-free strings. Reject duplicate keys
    // and rounded counters before deciding whether this is a cold start.
    if (JSON.stringify(value) !== text.replaceAll(/[ \t\r\n]/gu, "")) {
      throw invalid();
    }
    const attempt = decode(value);
    if ((attempt.launchOrdinal === 0) !== (attempt.previous === null)) {
      throw invalid();
    }
    return attempt;
  } finally {
    closeSync(fd);
  }
};

// A declared but unreadable predecessor must never select ordinary acquisition.
export const readLaunch = (file: string) => {
  try {
    return read(file);
  } catch {
    throw invalid();
  }
};
