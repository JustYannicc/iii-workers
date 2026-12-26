// The page where a person allows or denies a held call: where it listens, its address and the key its
// decisions are signed with. All of it is the machine's choice, from the environment: any
// caller of configuration::set can change a setting.
import { createHash, createPrivateKey } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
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
  /** The page's public origin, HTTPS: the only one a decision may come from. */
  readonly origin: string;
  /** The name a passkey is made for: the origin's host, so no page on another name can ask for it. */
  readonly rpId: string;
  /** The Unix socket the HTTPS server hands requests to, as an absolute path. */
  readonly socket: string;
  /** The socket's folder, closed to everyone else, where the passkeys are kept. */
  readonly folder: string;
  /** The private half of the key approval-gate knows this worker's decisions by. */
  readonly key: KeyObject;
}

/** Where the page is and what it remembers its links in, for a message's link; none while it is off. */
export const OpenPage = Context.Reference<
  Option.Option<Pick<Place, "folder" | "origin">>
>("inbox/OpenPage", { defaultValue: Option.none });

export const DECIDE_PATH = "/decide";
/** Where a "Take back" is posted. */
export const ALWAYS_PATH = `${DECIDE_PATH}/always`;
export const SIGN_IN_PATH = `${DECIDE_PATH}/sign-in`;
export const REGISTER_PATH = `${DECIDE_PATH}/register`;
/** Where the device that decides already answers for a second one. */
export const DEVICE_PATH = `${DECIDE_PATH}/device`;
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

/** What the page used to go by. A start that still names them expects a check that is gone. */
const REPLACED = ["INBOX_DECIDE_LOGIN", "INBOX_DECIDE_DEVICES"] as const;

type Environment = Readonly<Record<string, string | undefined>>;

const readSocket = (env: Environment) => {
  const socket = (env.INBOX_DECIDE_SOCKET ?? "").trim();
  return socket === "" || socket.endsWith("/")
    ? Effect.fail(misconfigured("INBOX_DECIDE_SOCKET must name a file"))
    : Effect.succeed(path.resolve(socket));
};

/** Where passkeys are kept and what page they are for, without the page's key: for the command line. */
export const passkeyPlace = (env: Environment) =>
  Effect.gen(function* readPasskeyPlace() {
    const socket = yield* readSocket(env);
    const origin = yield* readOrigin((env.INBOX_DECIDE_URL ?? "").trim());
    return { folder: path.dirname(socket), origin, socket };
  });

/** Where the page is, or undefined when INBOX_DECIDE_URL is unset: then it is off. */
export const pagePlace = (
  env: Environment
): Effect.Effect<Place | undefined, PageFailed> =>
  Effect.gen(function* readPlace() {
    for (const name of REPLACED) {
      if ((env[name] ?? "").trim() !== "") {
        return yield* misconfigured(
          `${name} no longer applies: the page goes by passkeys (README, "Deciding a held call"). Unset it`
        );
      }
    }
    if ((env.INBOX_DECIDE_URL ?? "").trim() === "") {
      return;
    }
    const place = yield* passkeyPlace(env);
    const key = yield* readKey((env.INBOX_DECIDE_KEY_FILE ?? "").trim());
    return { ...place, key, rpId: new URL(place.origin).hostname };
  });
