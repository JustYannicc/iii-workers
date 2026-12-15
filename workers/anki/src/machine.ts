// What belongs to the machine the worker runs on, from its environment: where the collection is,
// the Python that runs Anki's library, which secret holds the sync account, and the bucket
// backups go to. None of it is a setting, so no caller of configuration::set can point the
// worker at another folder, make it run another program, send the account's password to another
// address, or send copies of the collection to another bucket.
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

import { Effect, Redacted, Schema } from "effect";
import type { IIIWorker } from "iii-effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

/** The Anki release the worker is built and tested against: python/requirements.txt pins it. */
export const ANKI_VERSION = "26.11";

/**
 * The Python of python/.venv beside the worker's code, made by `pnpm --filter anki python` from
 * python/requirements.txt with every package's hash required. Nothing is fetched at start.
 */
const DEFAULT_PYTHON = [
  fileURLToPath(new URL("../python/.venv/bin/python", import.meta.url)),
];

const Words = Schema.Array(Schema.String).check(Schema.isMinLength(1));

/** ANKI_PYTHON: a JSON list of words, or one path to a Python with anki installed. */
const pythonOf = (value: string | undefined): readonly string[] => {
  if (value === undefined || value === "") {
    return DEFAULT_PYTHON;
  }
  return value.trimStart().startsWith("[")
    ? Schema.decodeUnknownSync(Schema.fromJsonString(Words))(value)
    : [value];
};

export interface Machine {
  /** The folder of the collection, its backups and the sync server's data; empty when unset. */
  readonly folder: string;
  /** The command that starts a Python with Anki's library. */
  readonly python: readonly string[];
  /** The secret holding the sync account (`secret://NAME`); empty: this collection does not sync. */
  readonly account: string;
  /** The storage bucket backups are copied to; empty: they stay in the folder. */
  readonly backupBucket: string;
  /**
   * Where the sync server listens, `HOST:PORT`; empty: loopback at the account's port, for an
   * HTTPS front (such as `tailscale serve`) that serves the account's address and passes requests
   * here. An address beyond loopback also needs serveBeyondLoopback.
   */
  readonly serveListen: string;
  /** ANKI_SERVE_BEYOND_LOOPBACK=1: serveListen may be an address beyond loopback. */
  readonly serveBeyondLoopback: boolean;
}

/**
 * ANKI_FOLDER (required), ANKI_PYTHON (a path or a JSON list of words; python/.venv by default),
 * ANKI_ACCOUNT (secret://ANKI_SYNC_ACCOUNT by default, empty for a collection that never syncs),
 * ANKI_BACKUP_BUCKET (files by default, empty to keep backups in the folder only),
 * ANKI_SERVE_LISTEN (loopback at the account's port by default) and ANKI_SERVE_BEYOND_LOOPBACK
 * (1 to let ANKI_SERVE_LISTEN be beyond loopback).
 */
export const machine = (): Machine => {
  const python = process.env.ANKI_PYTHON;
  return {
    account: process.env.ANKI_ACCOUNT ?? "secret://ANKI_SYNC_ACCOUNT",
    backupBucket: process.env.ANKI_BACKUP_BUCKET ?? "files",
    folder: process.env.ANKI_FOLDER ?? "",
    python: pythonOf(python),
    serveBeyondLoopback: process.env.ANKI_SERVE_BEYOND_LOOPBACK === "1",
    serveListen: process.env.ANKI_SERVE_LISTEN ?? "",
  };
};

/** The command that runs Python with Anki's library, followed by `args`. */
export const pythonCommand = (
  python: readonly string[],
  args: readonly string[]
): [string, string[]] => {
  const [command = "python3", ...rest] = python;
  return [command, [...rest, ...args]];
};

/** A sync account: the server's address with no credentials in it, and the sign-in. */
export interface Account {
  readonly endpoint: string;
  readonly host: string;
  readonly port: number;
  readonly username: string;
  readonly password: string;
  /** A hash of the whole secret, to notice a change without keeping it in the clear. */
  readonly fingerprint: string;
}

export type AccountRead =
  | { readonly kind: "none" }
  | { readonly kind: "problem"; readonly problem: string }
  | { readonly kind: "account"; readonly account: Account };

const DEFAULT_PORT: Record<string, number> = { "http:": 80, "https:": 443 };

/** The sign-in as written in the address, %-escapes decoded; undefined for a malformed escape. */
const decode = (
  username: string,
  password: string
): [string, string] | undefined => {
  try {
    return [decodeURIComponent(username), decodeURIComponent(password)];
  } catch {
    return undefined;
  }
};

const unreadable = (ref: string, what: string): AccountRead => ({
  kind: "problem",
  // check-public: allow-next-line the account's format, not a host
  problem: `${ref} ${what}: it is http://USER:PASSWORD@HOST:PORT/`,
});

/**
 * Reads the account from the secret store. The secret is one address with the sign-in in it,
 * check-public: allow-next-line the account's format, not a host
 * `http://USER:PASSWORD@HOST:PORT/` (characters such as @ or : in the password percent-encoded),
 * so the password only ever goes to the server it was stored with.
 */
export const readAccount = (
  ref: string
): Effect.Effect<AccountRead, never, IIIWorker> =>
  ref === ""
    ? Effect.succeed({ kind: "none" })
    : resolveSecret(ref).pipe(
        Effect.map((secret): AccountRead => {
          const value = Redacted.value(secret);
          let url: URL;
          try {
            url = new URL(value);
          } catch {
            return unreadable(ref, "is not an address");
          }
          if (
            !["http:", "https:"].includes(url.protocol) ||
            url.username === "" ||
            url.password === ""
          ) {
            return unreadable(ref, "lacks a username, a password or http(s)");
          }
          const decoded = decode(url.username, url.password);
          if (decoded === undefined) {
            return unreadable(ref, "has a malformed %-escape");
          }
          const [username, password] = decoded;
          // Anki's server reads its user as `username:password`, split at the first colon.
          if (username.includes(":")) {
            return unreadable(ref, "has a ':' in its username");
          }
          const path = url.pathname.endsWith("/")
            ? url.pathname
            : `${url.pathname}/`;
          return {
            account: {
              endpoint: `${url.protocol}//${url.host}${path}`,
              fingerprint: createHash("sha256").update(value).digest("hex"),
              host: url.hostname.replaceAll(/^\[|\]$/gu, ""),
              password,
              port: Number(url.port || DEFAULT_PORT[url.protocol]),
              username,
            },
            kind: "account",
          };
        }),
        Effect.catchTag("SecretUnavailable", (failure) =>
          Effect.succeed<AccountRead>({
            kind: "problem",
            problem: `${ref} could not be read (${failure.code})`,
          })
        )
      );
