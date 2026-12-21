import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  existsSync,
  realpathSync,
  statSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { Schema } from "effect";

export const privatePath = (value: string | undefined) => {
  if (value === undefined || !path.isAbsolute(value)) {
    throw new Error("Missing private file");
  }
  const parent = realpathSync(path.dirname(value));
  const info = statSync(parent);
  if (info.uid !== process.geteuid?.() || info.mode % 0o1000 !== 0o700) {
    throw new Error("Private directory required");
  }
  for (let dir = parent; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, ".git"))) {
      throw new Error("Keep restore files outside working trees");
    }
  }
  return path.join(parent, path.basename(value));
};

const file = (name: string) =>
  privatePath(process.env[`POOL_RESTORE_${name}_FILE`]);

const limit = 24 * 1024 * 1024;
export const bytes = (name: string) => {
  const fd = openSync(
    file(name),
    constants.O_RDONLY + constants.O_NOFOLLOW + constants.O_NONBLOCK
  );
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.geteuid?.() ||
      stat.mode % 0o1_0000 !== 0o600 ||
      stat.size === 0 ||
      stat.size > (name === "EVIDENCE" ? limit : 8192)
    ) {
      throw new Error("Unsafe input");
    }
    const data = readFileSync(fd);
    if (data.length !== stat.size) {
      throw new Error("Changed input");
    }
    return data;
  } finally {
    closeSync(fd);
  }
};

export const input = (name: string) =>
  new TextDecoder("utf-8", { fatal: true }).decode(bytes(name)).trim();

export const json = <A>(name: string, decode: (value: Schema.Json) => A): A => {
  const text = input(name);
  const value = Schema.decodeUnknownSync(Schema.Json)(JSON.parse(text));
  if (JSON.stringify(value) !== text) {
    throw new Error("Expected compact JSON");
  }
  return decode(value);
};

export const publish = (name: "EVIDENCE" | "TRANSFER", body: string) => {
  if (Buffer.byteLength(body) > limit) {
    throw new Error("Evidence too large");
  }
  const fd = openSync(file(name), "wx", 0o600);
  try {
    writeFileSync(fd, body);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
};
