import { createPrivateKey, randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import pathNode from "node:path";

import { Effect } from "effect";
import type { Generation } from "iii-effect-adapters/generation";
import { telemetryScope } from "pool-restore/telemetry";

import { hexId, hour, hourOf, unavailable } from "./pin.ts";
import type { Pending, PinWriter } from "./pin.ts";

const owned = (stat: Stats) =>
  stat.uid === process.geteuid?.() && stat.mode % 64 === 0;

const privateFile = (path: string) => {
  if (!pathNode.isAbsolute(path) || !lstatSync(path).isFile()) {
    throw unavailable();
  }
  const fd = openSync(
    path,
    constants.O_RDONLY + constants.O_NOFOLLOW + constants.O_NONBLOCK
  );
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || !owned(file) || file.size > 4096) {
      throw unavailable();
    }
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
};

export const signingKey = (path: string) => {
  const bytes = privateFile(path);
  try {
    const key = createPrivateKey({ key: bytes, format: "der", type: "pkcs8" });
    if (
      key.asymmetricKeyType !== "ed25519" ||
      !key.export({ format: "der", type: "pkcs8" }).equals(bytes)
    ) {
      throw unavailable();
    }
    return key;
  } finally {
    bytes.fill(0);
  }
};

const directory = (dir: string) => {
  const stat = lstatSync(dir);
  if (!pathNode.isAbsolute(dir) || !stat.isDirectory() || !owned(stat)) {
    throw unavailable();
  }
};

const randomId = () => randomBytes(32).toString("hex");

export const proposal = (
  token: Generation,
  predecessor: string,
  now: number
): Pending => {
  if (predecessor !== "initial" && !hexId.test(predecessor)) {
    throw unavailable();
  }
  return Object.freeze({
    token: Object.freeze({ ...token }),
    epoch: randomId(),
    predecessor,
    slot: hourOf(now) + hour,
    cutoffId: randomId(),
  });
};

const challenge = ({ token, epoch, predecessor, slot, cutoffId }: Pending) =>
  JSON.stringify({
    scope: telemetryScope(token.pool),
    generation: token.generation,
    epoch,
    predecessor,
    slot,
    cutoffId,
  });

const flushDirectory = (dir: string) => {
  const fd = openSync(dir, constants.O_RDONLY + constants.O_DIRECTORY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
};

export const offerDirectory = (root: string, pending: Pending) => {
  directory(root);
  const dir = pathNode.join(root, String(pending.slot));
  mkdirSync(dir, { mode: 0o700 });
  flushDirectory(root);
  return dir;
};

export const mark = (dir: string, state: "skipped" | "halted") => {
  directory(dir);
  writeFileSync(pathNode.join(dir, state), "", { flag: "wx", mode: 0o600 });
};

// An ambiguous publication cannot be discarded by a reset.
export const publicationVisible = (dir: string) =>
  lstatSync(pathNode.join(dir, "pin"), { throwIfNoEntry: false }) !== undefined;

export const acknowledged = (
  dir: string,
  pending: Pending,
  kind: "arm" | "reset" = "arm"
) => {
  try {
    directory(dir);
    return (
      privateFile(pathNode.join(dir, kind)).toString() ===
      (kind === "arm" ? challenge(pending) : pending.cutoffId)
    );
  } catch {
    return false;
  }
};

// An acknowledgement is valid only for the proposal still held in memory.
// Files never restore authority on boot. A fresh process generates a new epoch.
export const operatorWriter = (
  dir: string,
  proposed: Pending,
  active: () => boolean
): PinWriter => {
  directory(dir);
  const expected = challenge(proposed);
  const write = (name: string, text: string) => {
    directory(dir);
    writeFileSync(pathNode.join(dir, name), text, {
      mode: 0o600,
      flag: "wx",
      flush: true,
    });
  };
  write("challenge", expected);
  let phase: "offered" | "pending" | "closed" = "offered";
  const check = (input: Pending) => {
    directory(dir);
    if (
      !active() ||
      input.token.owner !== proposed.token.owner ||
      challenge(input) !== expected ||
      privateFile(pathNode.join(dir, "arm")).toString() !== expected
    ) {
      throw unavailable();
    }
  };
  return {
    reserve: (input) =>
      Effect.try({
        try: () => {
          if (phase !== "offered") {
            throw unavailable();
          }
          phase = "closed";
          check(input);
          // Leave a durable pending id for an operator after an ambiguous put.
          // It cannot be used to resume or to read hours.
          write("pending", expected);
          flushDirectory(dir);
          phase = "pending";
        },
        catch: unavailable,
      }),
    publish: (input, pin, authorized = active) =>
      Effect.try({
        try: () => {
          if (phase !== "pending") {
            throw unavailable();
          }
          phase = "closed";
          check(input);
          if (
            pin.cutoffId !== proposed.cutoffId ||
            hourOf(pin.capturedAtMs) !== proposed.slot ||
            privateFile(pathNode.join(dir, "pending")).toString() !== expected
          ) {
            throw unavailable();
          }
          write("confirmed", JSON.stringify(pin));
          if (!active() || !authorized()) {
            throw unavailable();
          }
          linkSync(pathNode.join(dir, "confirmed"), pathNode.join(dir, "pin"));
          flushDirectory(dir);
        },
        catch: unavailable,
      }),
  };
};
