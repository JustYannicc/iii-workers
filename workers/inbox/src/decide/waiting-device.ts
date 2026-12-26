// A second device that made its passkey and may not decide yet: the one that decides already has to say
// yes to it. One waits at a time, for ten minutes, in a file of its own beside the passkeys.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";

import { Option, Schema } from "effect";

import { isKept, keep, namesIn, PasskeyFields, replace } from "./passkeys.ts";
import type { Passkey } from "./passkeys.ts";

/** A phone and a computer. More would only be more to lose. */
export const MOST_DEVICES = 2;
export const WAITS_MS = 10 * 60_000;

const WaitingSchema = Schema.fromJsonString(
  Schema.Struct({
    counter: Schema.Int,
    passkey: PasskeyFields,
    until: Schema.Int,
  })
);
export type Waiting = typeof WaitingSchema.Type;

const fileIn = (folder: string) => path.join(folder, "waiting-device.json");

/** The device that waits now. One that can't be read or waited too long counts as none. */
export const waitingIn = (folder: string, now: number): Waiting | undefined => {
  if (!existsSync(fileIn(folder))) {
    return;
  }
  const waiting = Option.getOrUndefined(
    Option.liftThrowable(() =>
      Schema.decodeUnknownSync(WaitingSchema)(
        readFileSync(fileIn(folder), "utf-8")
      )
    )()
  );
  return waiting !== undefined &&
    now < waiting.until &&
    // One written for longer than a device waits is not one of ours.
    waiting.until <= now + WAITS_MS
    ? waiting
    : undefined;
};

export const letWait = (
  folder: string,
  { counter, passkey }: Pick<Waiting, "counter" | "passkey">,
  now: number
) => {
  replace(
    fileIn(folder),
    Schema.encodeSync(WaitingSchema)({
      counter,
      passkey,
      until: now + WAITS_MS,
    })
  );
};

/** Nobody waits any more. */
export const sendAway = (folder: string) => {
  rmSync(fileIn(folder), { force: true });
};

const isSame = (one: Passkey, other: Passkey) =>
  one.id === other.id && one.publicKey === other.publicKey;

/** Lets exactly this device decide, if it still waits, there is room, and the one that said yes still counts. */
export const admit = (
  folder: string,
  passkey: Passkey,
  { now, saidBy }: { readonly now: number; readonly saidBy: string }
) => {
  const waiting = waitingIn(folder, now);
  if (
    waiting === undefined ||
    !isKept(folder, saidBy) ||
    !isSame(waiting.passkey, passkey) ||
    namesIn(folder).length >= MOST_DEVICES
  ) {
    return false;
  }
  sendAway(folder);
  keep(folder, waiting.passkey, waiting.counter);
  return true;
};

/** Sends exactly this device away. False when it no longer waits. */
export const refuse = (folder: string, passkey: Passkey, now: number) => {
  const waiting = waitingIn(folder, now);
  if (waiting === undefined || !isSame(waiting.passkey, passkey)) {
    return false;
  }
  sendAway(folder);
  return true;
};

const CODES = 100_000_000;

/**
 * What both devices show, so that the person says yes to the one in front of them. It is worked out
 * from the new device's public key: another device's can't be shown under it.
 */
export const codeOf = ({ id, publicKey }: Passkey) => {
  const digits = String(
    createHash("sha256")
      .update(JSON.stringify(["inbox.device", id, publicKey]))
      .digest()
      .readUInt32BE(0) % CODES
  ).padStart(8, "0");
  return `${digits.slice(0, 4)} ${digits.slice(4)}`;
};
