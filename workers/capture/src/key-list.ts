// The devices that may use the listener with a key of their own, in one SQLite file that only the
// worker's user can open. The running worker and the `keys` command in a terminal share it. No
// engine function reads it, changes it or makes a code, or every program there could let one in.
import { createHash, randomInt } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { isIP, SocketAddress } from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

const VERSION = 1;
const CODE_MS = 10 * 60_000;
/**
 * Wrong codes until the code that waits is void. Only one waits at a time, so this limits all tries
 * together, and a person can make a new code at once.
 */
const TRIES = 5;
/** 32 letters and digits that are hard to mix up: five random bits each, twelve of them. */
const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 12;

const TABLES = `
CREATE TABLE IF NOT EXISTS devices (
  nr INTEGER PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  says TEXT NOT NULL,
  let_in_at INTEGER NOT NULL,
  told_at INTEGER,
  taken_back_at INTEGER
) STRICT;
CREATE TABLE IF NOT EXISTS code (
  one INTEGER PRIMARY KEY CHECK (one = 1),
  digest TEXT NOT NULL,
  ends_at INTEGER NOT NULL,
  machines TEXT NOT NULL,
  tries INTEGER NOT NULL
) STRICT;
`;

/**
 * Whether the device may read captures too, or only put them in. Added after the first lists: what
 * was let in before could read, and a version that doesn't know the column still opens the file.
 */
const READS = "reads INTEGER NOT NULL DEFAULT 1";

const DEVICES =
  "SELECT nr, key, says, let_in_at, reads, taken_back_at FROM devices";

const Device = Schema.Struct({
  key: Schema.String,
  let_in_at: Schema.Int,
  nr: Schema.Int,
  reads: Schema.Int,
  says: Schema.String,
  taken_back_at: Schema.NullOr(Schema.Int),
});
const Code = Schema.Struct({
  digest: Schema.String,
  ends_at: Schema.Int,
  machines: Schema.String,
  reads: Schema.Int,
  tries: Schema.Int,
});
const Columns = Schema.Array(Schema.Struct({ name: Schema.String }));
const Version = Schema.Struct({ user_version: Schema.Int });

const oneDevice = Schema.decodeUnknownSync(Schema.UndefinedOr(Device));
const allDevices = Schema.decodeUnknownSync(Schema.Array(Device));
const oneCode = Schema.decodeUnknownSync(Schema.UndefinedOr(Code));
const allColumns = Schema.decodeUnknownSync(Columns);
const oneVersion = Schema.decodeUnknownSync(Version);

const PRIVATE_FOLDER = 0o700;
const PRIVATE_FILE = 0o600;
const MODES = 0o1_0000;

/** Make the file, unless it is there: the worker and the command may both start on a new one. */
const make = (file: string) => {
  try {
    closeSync(openSync(file, "wx", PRIVATE_FILE));
    return true;
  } catch (error) {
    if (lstatSync(file, { throwIfNoEntry: false }) === undefined) {
      throw error;
    }
    return false;
  }
};

/**
 * Refuse a folder or a file that anybody else could change or read. Never repair one. Whether the
 * file is new.
 */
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
  const isNew = make(file);
  const found = lstatSync(file);
  if (
    !found.isFile() ||
    found.uid !== user ||
    found.mode % MODES !== PRIVATE_FILE
  ) {
    throw new Error(`${file} must be this user's own file, with mode 0600`);
  }
  return { found, isNew };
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

/**
 * What a device calls itself. It is shown in a terminal and in a notice, so nothing that could
 * steer the one or be a link in the other.
 */
export const isName = (says: string) =>
  /^[^\p{C}]{1,60}$/u.test(says) &&
  says.trim() !== "" &&
  !/:\/\/|www\./iu.test(says);

/** What a person compares on both sides: the beginning of the key's SHA-256. */
export const fingerprint = (key: string) =>
  createHash("sha256")
    .update(Buffer.from(key, "base64url"))
    .digest("hex")
    .slice(0, 12)
    .replaceAll(/(?<four>.{4})(?=.)/gu, "$<four>-");

/** An IP address in the one way it is compared here, or nothing when it is none. */
export const addressOf = (text: string) => {
  const family = isIP(text);
  return family === 0
    ? undefined
    : new SocketAddress({
        address: text,
        family: family === 6 ? "ipv6" : "ipv4",
      }).address;
};

/** Where a key stands, and as which device once it was let in. */
export type Standing =
  | { readonly is: "in" | "taken back"; readonly nr: number }
  | { readonly is: "unknown" };

/** Open the list in `file`, creating it when it isn't there. */
export const openKeyList = (file: string) => {
  const { found: opened, isNew } = keepPrivate(file);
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

  alone(() => {
    for (const table of ["devices", "code"]) {
      const columns = allColumns(
        db.prepare(`PRAGMA table_info(${table})`).all()
      );
      if (!columns.some(({ name }) => name === "reads")) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${READS}`);
      }
    }
  });
  const byKey = db.prepare(`${DEVICES} WHERE key = ?`);
  const byNr = db.prepare(`${DEVICES} WHERE nr = ?`);

  // A file that was moved away or replaced would go on being read here, while the command changes
  // another one. Nobody with a key gets in then, until a person looked and started the worker anew.
  const still = () => {
    const now = lstatSync(file, { throwIfNoEntry: false });
    if (now?.ino !== opened.ino || now.dev !== opened.dev) {
      throw new Error(`${file} is not the file that was opened`);
    }
  };

  /** The code that waits, if this one is it and comes from where it may. A wrong one is counted. */
  const goodCode = (code: string, from: string | undefined, now: number) => {
    const waiting = oneCode(
      db
        .prepare("SELECT digest, ends_at, machines, reads, tries FROM code")
        .get()
    );
    if (
      waiting === undefined ||
      waiting.ends_at <= now ||
      waiting.tries >= TRIES
    ) {
      return;
    }
    const good =
      waiting.digest === digestOf(code) &&
      (waiting.machines === "" ||
        (from !== undefined && waiting.machines.split(",").includes(from)));
    if (!good) {
      db.exec("UPDATE code SET tries = tries + 1");
    }
    return good ? waiting : undefined;
  };

  return {
    close: () => {
      if (db.isOpen) {
        db.close();
      }
    },
    /** Every device that was ever let in, by number. */
    devices: () => {
      still();
      return allDevices(db.prepare(`${DEVICES} ORDER BY nr`).all());
    },
    /** Whether this device may still come in. */
    isIn: (nr: number) => {
      still();
      return oneDevice(byNr.get(nr))?.taken_back_at === null;
    },
    /** Whether the file was made just now, with nobody on it. */
    isNew,
    /**
     * Use the code up for this key. The device's number, or nothing when the code isn't good:
     * nobody learns whether it was wrong, used, too old or from another machine.
     */
    letIn: (
      {
        code,
        from,
        key,
        says,
      }: {
        readonly code: string;
        readonly from: string | undefined;
        readonly key: string;
        readonly says: string;
      },
      now: number
    ) => {
      still();
      return alone(() => {
        const waiting = goodCode(code, from, now);
        if (waiting === undefined) {
          return;
        }
        // A key that was taken back stays out: the device makes a new one.
        const known = oneDevice(byKey.get(key));
        if (known !== undefined && known.taken_back_at !== null) {
          return;
        }
        db.exec("DELETE FROM code");
        if (known !== undefined) {
          if (known.reads !== waiting.reads) {
            // The person chose anew, and hears of it as of a new device.
            db.prepare(
              "UPDATE devices SET reads = ?, let_in_at = ?, told_at = NULL WHERE nr = ?"
            ).run(waiting.reads, now, known.nr);
          }
          return known.nr;
        }
        db.prepare(
          "INSERT INTO devices (key, says, let_in_at, reads) VALUES (?, ?, ?, ?)"
        ).run(key, says, now, waiting.reads);
        return oneDevice(byKey.get(key))?.nr;
      });
    },
    /**
     * A code that lets one device in, once, within ten minutes, and from these addresses only when
     * there are any. An earlier one is void. The device may only put captures in, unless the code
     * `reads`.
     */
    newCode: (
      now: number,
      {
        machines = [],
        reads = false,
      }: {
        readonly machines?: readonly string[];
        readonly reads?: boolean;
      } = {}
    ) => {
      still();
      const letters = Array.from(
        { length: CODE_LENGTH },
        () => LETTERS[randomInt(LETTERS.length)]
      ).join("");
      db.prepare(
        "INSERT OR REPLACE INTO code (one, digest, ends_at, machines, reads, tries) VALUES (1, ?, ?, ?, ?, 0)"
      ).run(
        digestOf(letters),
        now + CODE_MS,
        machines.join(","),
        Number(reads)
      );
      return {
        code: letters.replaceAll(/(?<four>.{4})(?=.)/gu, "$<four>-"),
        endsAt: now + CODE_MS,
      };
    },
    /** Whether this device may read captures, and not only put them in. */
    reads: (nr: number) => {
      still();
      return oneDevice(byNr.get(nr))?.reads === 1;
    },
    standing: (key: string): Standing => {
      still();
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
    takeBack: (nr: number, now: number) => {
      still();
      return (
        db
          .prepare(
            "UPDATE devices SET taken_back_at = ? WHERE nr = ? AND taken_back_at IS NULL"
          )
          .run(now, nr).changes > 0
      );
    },
    /** The person was told of this device. */
    told: (nr: number, now: number) => {
      db.prepare("UPDATE devices SET told_at = ? WHERE nr = ?").run(now, nr);
    },
    /** The devices the person wasn't told of yet, also ones taken off since. */
    untold: () => {
      still();
      return allDevices(
        db.prepare(`${DEVICES} WHERE told_at IS NULL ORDER BY nr`).all()
      );
    },
  };
};

export type KeyList = ReturnType<typeof openKeyList>;
