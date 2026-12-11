// What belongs to the machine the worker runs on, from its environment: where the collection is,
// the Python that runs Anki's library, which secret holds the sync account, and the bucket
// backups go to. None of it is a setting, so no caller of configuration::set can point the
// worker at another folder, make it run another program, send the account's password to another
// address, or send copies of the collection to another bucket.
import { createHash } from "node:crypto";

import { Effect, Redacted, Schema } from "effect";
import type { IIIWorker } from "iii-effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

/** The Anki release the worker is built and tested against; the bridge and the server use it. */
export const ANKI_VERSION = "26.11";

const DEFAULT_PYTHON = [
  "uv",
  "run",
  "--no-project",
  "--quiet",
  "--python",
  "3.12",
  "--with",
  `anki==${ANKI_VERSION}`,
  "python",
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
}

/**
 * ANKI_FOLDER (required), ANKI_PYTHON (a path or a JSON list of words; uv fetching anki by
 * default), ANKI_ACCOUNT (secret://ANKI_SYNC_ACCOUNT by default, empty for a collection that never
 * syncs) and ANKI_BACKUP_BUCKET (files by default, empty to keep backups in the folder only).
 */
export const machine = (): Machine => {
  const python = process.env.ANKI_PYTHON;
  return {
    account: process.env.ANKI_ACCOUNT ?? "secret://ANKI_SYNC_ACCOUNT",
    backupBucket: process.env.ANKI_BACKUP_BUCKET ?? "files",
    folder: process.env.ANKI_FOLDER ?? "",
    python: pythonOf(python),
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
