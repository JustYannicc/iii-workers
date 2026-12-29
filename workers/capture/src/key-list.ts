// The devices that may use the listener with a key of their own, in one SQLite file that only the
// worker's user can open. The running worker and the `keys` command in a terminal share it. No
// engine function reads it, changes it or makes a code, or every program there could let one in.
import { createHash, randomInt } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

const VERSION = 1;
const CODE_MS = 10 * 60_000;
/** Wrong codes until the code that waits is void. */
const TRIES = 10;
/** 32 letters and digits that are hard to mix up: five random bits each, twelve of them. */
const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 12;

const TABLES = `
CREATE TABLE IF NOT EXISTS devices (
  nr INTEGER PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  says TEXT NOT NULL,
  let_in_at INTEGER NOT NULL,
  taken_back_at INTEGER
) STRICT;
CREATE TABLE IF NOT EXISTS code (
  one INTEGER PRIMARY KEY CHECK (one = 1),
  digest TEXT NOT NULL,
  ends_at INTEGER NOT NULL,
  tries INTEGER NOT NULL
) STRICT;
`;

const DEVICES = "SELECT nr, says, let_in_at, taken_back_at FROM devices";

const Device = Schema.Struct({
  let_in_at: Schema.Int,
  nr: Schema.Int,
  says: Schema.String,
  taken_back_at: Schema.NullOr(Schema.Int),
});
const Code = Schema.Struct({
  digest: Schema.String,
  ends_at: Schema.Int,
  tries: Schema.Int,
});
const Version = Schema.Struct({ user_version: Schema.Int });

const oneDevice = Schema.decodeUnknownSync(Schema.UndefinedOr(Device));
const allDevices = Schema.decodeUnknownSync(Schema.Array(Device));
const oneCode = Schema.decodeUnknownSync(Schema.UndefinedOr(Code));
const oneVersion = Schema.decodeUnknownSync(Version);

const PRIVATE_FOLDER = 0o700;
const PRIVATE_FILE = 0o600;
const MODES = 0o1_0000;

/** Refuse a folder or a file that anybody else could change or read. Never repair one. */
const keepPrivate = (file: string) => {
  const folder = path.dirname(file);
  mkdirSync(folder, { mode: PRIVATE_FOLDER, recursive: true });
  const user = process.geteuid?.();
  const around = lstatSync(folder);
  if (
    !around.isDirectory() ||
    around.uid !== user ||
    around.mode % MODES !== PRIVATE_FOLDER
  ) {
    throw new Error(`${folder} must be this user's own, with mode 0700`);
  }
  if (lstatSync(file, { throwIfNoEntry: false }) === undefined) {
    closeSync(openSync(file, "wx", PRIVATE_FILE));
  }
  const found = lstatSync(file);
  if (
    !found.isFile() ||
    found.uid !== user ||
    found.mode % MODES !== PRIVATE_FILE
  ) {
    throw new Error(`${file} must be this user's own file, with mode 0600`);
  }
};

/** A code as it was made, however a person typed it. */
const digestOf = (code: string) =>
  createHash("sha256")
    .update(
      code
        .toUpperCase()
        .replaceAll(/[\s-]/gu, "")
        .replaceAll("O", "0")
        .replaceAll(/[IL]/gu, "1")
    )
    .digest("base64url");

/** What a device calls itself: shown in a terminal, so nothing that could steer one. */
export const isName = (says: string) => /^[^\p{C}]{1,60}$/u.test(says);

/** Where a key stands, and as which device once it was let in. */
export type Standing =
  | { readonly is: "in" | "taken back"; readonly nr: number }
  | { readonly is: "unknown" };

/** Open the list in `file`, creating it when it isn't there. */
export const openKeyList = (file: string) => {
  keepPrivate(file);
  const db = new DatabaseSync(file, { timeout: 1000 });
  const { user_version: version } = oneVersion(
    db.prepare("PRAGMA user_version").get()
  );
  if (version !== 0 && version !== VERSION) {
    db.close();
    throw new Error(`${file} is a key list of version ${version}`);
  }
  // A person may take a device off and pull the plug: every change is on disk before the answer.
  db.exec(`PRAGMA synchronous = FULL; PRAGMA user_version = ${VERSION};`);
  db.exec(TABLES);

  const byKey = db.prepare(`${DEVICES} WHERE key = ?`);
  const byNr = db.prepare(`${DEVICES} WHERE nr = ?`);

  /** Run `work` alone, across processes, and keep all of it or nothing. */
  const alone = <A>(work: () => A) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const done = work();
      db.exec("COMMIT");
      return done;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };

  const waitingCode = () =>
    oneCode(db.prepare("SELECT digest, ends_at, tries FROM code").get());

  return {
    close: () => {
      if (db.isOpen) {
        db.close();
      }
    },
    /** Every device that was ever let in, by number. */
    devices: () => allDevices(db.prepare(`${DEVICES} ORDER BY nr`).all()),
    /** Whether this device may still come in. */
    isIn: (nr: number) => oneDevice(byNr.get(nr))?.taken_back_at === null,
    /** Use the code up for this key. The device's number, or nothing when the code isn't good. */
    letIn: (code: string, key: string, says: string, now: number) =>
      alone(() => {
        const waiting = waitingCode();
        if (
          waiting === undefined ||
          waiting.ends_at <= now ||
          waiting.tries >= TRIES
        ) {
          return;
        }
        if (waiting.digest !== digestOf(code)) {
          db.exec("UPDATE code SET tries = tries + 1");
          return;
        }
        // A key that was taken back stays out: the device makes a new one.
        const known = oneDevice(byKey.get(key));
        if (known !== undefined && known.taken_back_at !== null) {
          return;
        }
        db.exec("DELETE FROM code");
        if (known !== undefined) {
          return known.nr;
        }
        db.prepare(
          "INSERT INTO devices (key, says, let_in_at) VALUES (?, ?, ?)"
        ).run(key, says, now);
        return oneDevice(byKey.get(key))?.nr;
      }),
    /** A code that lets one device in, once, within ten minutes. An earlier one is void. */
    newCode: (now: number) => {
      const letters = Array.from(
        { length: CODE_LENGTH },
        () => LETTERS[randomInt(LETTERS.length)]
      ).join("");
      db.prepare(
        "INSERT OR REPLACE INTO code (one, digest, ends_at, tries) VALUES (1, ?, ?, 0)"
      ).run(digestOf(letters), now + CODE_MS);
      return {
        code: letters.replaceAll(/(?<four>.{4})(?=.)/gu, "$<four>-"),
        endsAt: now + CODE_MS,
      };
    },
    standing: (key: string): Standing => {
      const known = oneDevice(byKey.get(key));
      if (known === undefined) {
        return { is: "unknown" };
      }
      return {
        is: known.taken_back_at === null ? "in" : "taken back",
        nr: known.nr,
      };
    },
    /** Take a device off. Whether there was one to take off. */
    takeBack: (nr: number, now: number) =>
      db
        .prepare(
          "UPDATE devices SET taken_back_at = ? WHERE nr = ? AND taken_back_at IS NULL"
        )
        .run(now, nr).changes > 0,
  };
};

export type KeyList = ReturnType<typeof openKeyList>;
