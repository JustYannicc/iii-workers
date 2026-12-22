// The token a worker signs in to 1Password with, whichever way it reaches 1Password: from the
// environment or a file the environment names, never from settings, and never from the secrets
// worker whose values this worker keeps.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { Config, Effect, Option, Redacted } from "effect";

import { StoreFailed, storeOver } from "./store.ts";
import type { Port, TokenState } from "./store.ts";

/** Whether bit `bit` (0o002, 0o020, …) is set in a file mode. */
const hasBit = (mode: number, bit: number) => Math.floor(mode / bit) % 2 === 1;

/**
 * Whether only this process's user can read or replace the token file: a regular file, not a
 * symbolic link, owned by this user with no group or other rights, in a folder owned by this user
 * that no one else may write to (so the file cannot be swapped).
 */
const ownedAlone = (filePath: string) => {
  const uid = process.getuid?.();
  const file = lstatSync(filePath);
  const folder = statSync(path.dirname(filePath));
  return (
    file.isFile() &&
    !file.isSymbolicLink() &&
    (uid === undefined || (file.uid === uid && folder.uid === uid)) &&
    // The low six bits of a mode are the group's and others' rights.
    file.mode % 0o100 === 0 &&
    !hasBit(folder.mode, 0o020) &&
    !hasBit(folder.mode, 0o002)
  );
};

/** The token, or why there is none to use. */
export type TokenRead =
  | { readonly token: string }
  | { readonly problem: Exclude<TokenState, "present"> };

/**
 * The token, read now: the one given in the environment, else the first line of the file the
 * environment names. That file is used only while no other user may read it
 * (no group or other bits, where the platform has them). Read each time it is needed, so a file
 * put there after the worker started, or replaced, is used without a restart.
 */
export const tokenFrom =
  (given: Option.Option<Redacted.Redacted>, file: Option.Option<string>) =>
  (): TokenRead => {
    const fromEnv = given.pipe(
      Option.map((token) => Redacted.value(token).trim()),
      Option.filter((token) => token !== ""),
      Option.getOrUndefined
    );
    if (fromEnv !== undefined) {
      return { token: fromEnv };
    }
    if (Option.isNone(file)) {
      return { problem: "token_missing" };
    }
    try {
      if (process.platform !== "win32" && !ownedAlone(file.value)) {
        return { problem: "token_file_exposed" };
      }
      const [line = ""] = readFileSync(file.value, "utf-8").split(/\r?\n/u);
      const token = line.trim();
      return token === "" ? { problem: "token_missing" } : { token };
    } catch {
      return { problem: "token_missing" };
    }
  };

/** Where a token comes from: the variable that holds it, and the one that names its file. */
export const tokenSource = (names: {
  readonly token: string;
  readonly file: string;
}) =>
  Effect.gen(function* readSource() {
    const given = yield* Config.option(Config.Redacted(names.token)).pipe(
      Effect.orElseSucceed(() => Option.none<Redacted.Redacted>())
    );
    const file = yield* Config.option(Config.String(names.file)).pipe(
      Effect.map(Option.filter((named) => named.trim() !== "")),
      Effect.orElseSucceed(() => Option.none<string>())
    );
    return {
      named: Option.isSome(given) || Option.isSome(file),
      read: tokenFrom(given, file),
    };
  });

/**
 * The store signed in with the token `read` gives now. Without one the worker still starts, every
 * call answers why there is none, and a token that appears or changes later is used on the next
 * call. `open` makes the port for a token; undefined when no token can ever come.
 */
export const storeSignedIn = (
  read: () => TokenRead,
  open: ((token: string) => Promise<Port>) | undefined
) => {
  // The token the cached client signed in with: a different one now means sign in again.
  let signedInWith: string | undefined;
  const connect =
    open === undefined
      ? undefined
      : async () => {
          const now = read();
          if ("problem" in now) {
            throw new StoreFailed({ kind: now.problem });
          }
          signedInWith = now.token;
          return await open(now.token);
        };
  const state = (): TokenState => {
    const now = read();
    return "problem" in now ? now.problem : "present";
  };
  const stale = () => {
    const now = read();
    return !("token" in now) || now.token !== signedInWith;
  };
  // Never the token: a hash of it, enough to tell one token from the next.
  const tag = () => {
    const now = read();
    return "token" in now
      ? createHash("sha256").update(now.token).digest("hex").slice(0, 16)
      : "";
  };
  return storeOver(connect, state, stale, tag);
};
