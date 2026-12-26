// The passkeys that may decide, and the one link that lets a device make one. All of it is files in
// the folder of the page's socket, which only this worker's user and root can enter: public halves,
// how often each key said it was used, and the link's token as a hash. No function writes them.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { Schema } from "effect";

const OWNER_ONLY = { file: 0o600, folder: 0o700 };
const NAME_CHARS = 32;
const TOKEN_BYTES = 32;
/** How long a link to make a passkey works. */
export const INVITED_MS = 10 * 60_000;

/** What a device can be, as its browser says. Only to tell two apart: nothing is decided by it. */
const KINDS = ["Android", "iPhone", "iPad", "Mac", "Windows", "Linux"] as const;
export type Kind = (typeof KINDS)[number];

export const PasskeyFields = Schema.Struct({
  added: Schema.Int,
  /** The credential's id as the browser says it, base64url. */
  id: Schema.String,
  /** One of `KINDS`, or a word of a later version: a label keeps nobody out. */
  kind: Schema.optionalKey(Schema.String),
  /** The public half in COSE, base64url. */
  publicKey: Schema.String,
  /** Whether the device may copy the key to others of the same account. */
  synced: Schema.Boolean,
});
const PasskeySchema = Schema.fromJsonString(PasskeyFields);
export type Passkey = typeof PasskeySchema.Type;

const InviteSchema = Schema.fromJsonString(
  Schema.Struct({
    /** Made while a device decided already, so it lets another one ask and never decide by itself. */
    beside: Schema.optionalKey(Schema.Boolean),
    hash: Schema.String,
    until: Schema.Int,
  })
);
const CounterSchema = Schema.fromJsonString(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
);

/** What a passkey's device is, in words; undefined when it is not known. */
export const deviceOf = ({
  kind: said,
}: Pick<Passkey, "kind">): string | undefined => {
  const kind = KINDS.find((each) => each === said);
  if (kind === undefined) {
    return;
  }
  if (kind === "Windows" || kind === "Linux") {
    return `a ${kind} computer`;
  }
  return kind === "Android"
    ? "an Android device"
    : `${kind === "Mac" ? "a" : "an"} ${kind}`;
};

/** The first that the browser names. An Android one names Linux too. */
export const kindOf = (userAgent: string | undefined): Kind | undefined =>
  KINDS.find((kind) => userAgent?.includes(kind) === true);

const hashOf = (value: string) => createHash("sha256").update(value).digest();

/** What a passkey is called in files, sessions and the command line. */
export const nameOf = (id: string) =>
  hashOf(id).toString("hex").slice(0, NAME_CHARS);

const keysIn = (folder: string) => path.join(folder, "passkeys");
const keyFile = (folder: string, name: string) =>
  path.join(keysIn(folder), `${name}.json`);
const counterFile = (folder: string, name: string) =>
  path.join(keysIn(folder), `${name}.counter`);
const inviteFile = (folder: string) => path.join(folder, "invite.json");

/** Puts the whole file there at once, so nobody reads half of it. */
export const replace = (file: string, content: string) => {
  const written = `${file}.${randomBytes(4).toString("hex")}`;
  try {
    writeFileSync(written, content, { flag: "wx", mode: OWNER_ONLY.file });
    renameSync(written, file);
  } catch (error) {
    rmSync(written, { force: true });
    throw error;
  }
};

const KEY_FILE = /^(?<name>[\da-f]{32})\.json$/u;

/** The names of all that are kept, readable or not. */
export const namesIn = (folder: string): readonly string[] =>
  existsSync(keysIn(folder))
    ? readdirSync(keysIn(folder)).flatMap((file) => {
        const name = KEY_FILE.exec(file)?.groups?.name;
        return name === undefined ? [] : [name];
      })
    : [];

/** One passkey by its name. Throws when it can't be read. */
export const passkeyNamed = (folder: string, name: string): Passkey =>
  Schema.decodeUnknownSync(PasskeySchema)(
    readFileSync(keyFile(folder, name), "utf-8")
  );

/** Every passkey that may decide now. Throws when one cannot be read: then nobody gets in. */
export const passkeysIn = (folder: string): readonly Passkey[] =>
  namesIn(folder).map((name) => passkeyNamed(folder, name));

export const isKept = (folder: string, name: string) =>
  existsSync(keyFile(folder, name));

/** How often the key said it was used, last time. A synced one always says 0. */
export const counterOf = (folder: string, name: string) =>
  existsSync(counterFile(folder, name))
    ? Schema.decodeUnknownSync(CounterSchema)(
        readFileSync(counterFile(folder, name), "utf-8")
      )
    : 0;

/** Its own file, so that writing it can never bring back a key that was just forgotten. */
export const saveCounter = (folder: string, name: string, counter: number) => {
  replace(counterFile(folder, name), String(counter));
};

/** Puts the whole file there at once, and only where there is none. */
const place = (file: string, content: string) => {
  const written = `${file}.${randomBytes(4).toString("hex")}`;
  try {
    writeFileSync(written, content, {
      flag: "wx",
      flush: true,
      mode: OWNER_ONLY.file,
    });
    linkSync(written, file);
  } finally {
    rmSync(written, { force: true });
  }
};

/**
 * Adds one passkey. Its file is written once and never changed. Half of one would keep everybody out,
 * the other device too.
 */
export const keep = (folder: string, passkey: Passkey, counter: number) => {
  mkdirSync(keysIn(folder), { mode: OWNER_ONLY.folder, recursive: true });
  const name = nameOf(passkey.id);
  place(keyFile(folder, name), Schema.encodeSync(PasskeySchema)(passkey));
  try {
    saveCounter(folder, name, counter);
  } catch (error) {
    // Whoever adds it hears that it failed, so it must not count.
    rmSync(keyFile(folder, name), { force: true });
    throw error;
  }
};

/** Takes a passkey away, and every session it opened. False when there is none of that name. */
export const forget = (folder: string, name: string) => {
  if (!/^[\da-f]{32}$/u.test(name) || !isKept(folder, name)) {
    return false;
  }
  rmSync(keyFile(folder, name));
  rmSync(counterFile(folder, name), { force: true });
  return true;
};

/** Makes the one link that works now, and answers its token. An older link stops working. */
export const invite = (folder: string, now: number) => {
  mkdirSync(folder, { mode: OWNER_ONLY.folder, recursive: true });
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  replace(
    inviteFile(folder),
    Schema.encodeSync(InviteSchema)({
      beside: namesIn(folder).length > 0,
      hash: hashOf(token).toString("hex"),
      until: now + INVITED_MS,
    })
  );
  return token;
};

export const isInvited = (folder: string, token: string, now: number) => {
  if (!existsSync(inviteFile(folder))) {
    return false;
  }
  const { beside, hash, until } = Schema.decodeUnknownSync(InviteSchema)(
    readFileSync(inviteFile(folder), "utf-8")
  );
  const wanted = Buffer.from(hash, "hex");
  const given = hashOf(token);
  return (
    wanted.length === given.length &&
    timingSafeEqual(wanted, given) &&
    now < until &&
    // One written for longer than a link lasts is not one of ours.
    until <= now + INVITED_MS &&
    // The device that would have to say yes is gone.
    !(beside === true && namesIn(folder).length === 0)
  );
};

/** No link works any more. */
export const endInvite = (folder: string) => {
  rmSync(inviteFile(folder), { force: true });
};

/** Uses the link up. Only the first of several gets true. */
export const spendInvite = (folder: string, token: string, now: number) => {
  if (!isInvited(folder, token, now)) {
    return false;
  }
  rmSync(inviteFile(folder));
  return true;
};
