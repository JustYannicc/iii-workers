// The page where a person allows or denies a held call: where it listens, whom it answers and the
// key its decisions are signed with. All of it is the machine's choice, from the environment: any
// caller of configuration::set can change a setting.
import { createHash, createPrivateKey } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { isIPv4, isIPv6 } from "node:net";
import path from "node:path";

import { Context, Data, Effect, Option } from "effect";

/** Why the page did not start. `detail` names a variable or an address, never what a file holds. */
export class PageFailed extends Data.TaggedError("PageFailed")<{
  readonly reason: "misconfigured" | "bind";
  readonly detail: string;
}> {
  override get message() {
    return `${this.reason}: ${this.detail}`;
  }
}

export interface Place {
  /** The one Tailscale login it answers, lowercase. */
  readonly login: string;
  /** The tailnet addresses of the devices it answers, written as `addressOf` writes them. */
  readonly devices: ReadonlySet<string>;
  /** The page's public origin, HTTPS with its port: the only one a decision may come from. */
  readonly origin: string;
  /** The Unix socket Tailscale Serve hands requests to, as an absolute path. */
  readonly socket: string;
  /** The private half of the key approval-gate knows this worker's decisions by. */
  readonly key: KeyObject;
}

/** The page's public origin, for a message's link; none while the page is off. */
export const PageOrigin = Context.Reference<Option.Option<string>>(
  "inbox/PageOrigin",
  { defaultValue: Option.none }
);

export const DECIDE_PATH = "/decide";
/** Where a "Take back" is posted. */
export const ALWAYS_PATH = `${DECIDE_PATH}/always`;
const HELD_ID_CHARS = 32;

/** A held call's name in a link: it opens the page and says nothing about the call. */
export const heldId = (sessionId: string, functionCallId: string) =>
  createHash("sha256")
    .update(JSON.stringify([sessionId, functionCallId]))
    .digest("hex")
    .slice(0, HELD_ID_CHARS);

export const linkTo = (origin: string, id: string) =>
  `${origin}${DECIDE_PATH}/${id}`;

const misconfigured = (detail: string) =>
  new PageFailed({ detail, reason: "misconfigured" });

const readOrigin = (given: string) => {
  const url = URL.parse(given);
  return url !== null &&
    url.protocol === "https:" &&
    url.origin === given.replace(/\/$/u, "")
    ? Effect.succeed(url.origin)
    : Effect.fail(
        misconfigured("INBOX_DECIDE_URL must be an https origin, no path")
      );
};

/** An IP address in its one usual spelling; undefined for anything else. */
export const addressOf = (given: string) => {
  if (isIPv4(given)) {
    return given;
  }
  return isIPv6(given) && !given.includes("%")
    ? new URL(`http://[${given}]`).hostname.slice(1, -1)
    : undefined;
};

const readDevices = (given: string) =>
  Effect.gen(function* readAddresses() {
    const devices = new Set<string>();
    for (const each of given.split(",")) {
      const address = addressOf(each.trim());
      if (address === undefined) {
        return yield* misconfigured(
          "INBOX_DECIDE_DEVICES must list the tailnet addresses of the devices that may decide, separated by commas"
        );
      }
      devices.add(address);
    }
    return devices;
  });

const readKey = (file: string) =>
  Effect.try({
    catch: () =>
      misconfigured(
        "INBOX_DECIDE_KEY_FILE must name a readable Ed25519 private key (PKCS#8 PEM)"
      ),
    try: () => createPrivateKey(readFileSync(file, "utf-8")),
  }).pipe(
    Effect.filterOrFail(
      (key) => key.asymmetricKeyType === "ed25519",
      () => misconfigured("INBOX_DECIDE_KEY_FILE must hold an Ed25519 key")
    )
  );

/** Where the page is, or undefined when INBOX_DECIDE_LOGIN names nobody: then it is off. */
export const pagePlace = (
  env: Readonly<Record<string, string | undefined>>
): Effect.Effect<Place | undefined, PageFailed> =>
  Effect.gen(function* readPlace() {
    const login = (env.INBOX_DECIDE_LOGIN ?? "").trim().toLowerCase();
    if (login === "") {
      return;
    }
    if (/[\s,*]/u.test(login)) {
      return yield* misconfigured("INBOX_DECIDE_LOGIN must be one exact login");
    }
    const devices = yield* readDevices(env.INBOX_DECIDE_DEVICES ?? "");
    const socket = (env.INBOX_DECIDE_SOCKET ?? "").trim();
    if (socket === "" || socket.endsWith("/")) {
      return yield* misconfigured("INBOX_DECIDE_SOCKET must name a file");
    }
    const origin = yield* readOrigin((env.INBOX_DECIDE_URL ?? "").trim());
    const key = yield* readKey((env.INBOX_DECIDE_KEY_FILE ?? "").trim());
    return { devices, key, login, origin, socket: path.resolve(socket) };
  });
