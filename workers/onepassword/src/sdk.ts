// The store over 1Password's JavaScript SDK, signed in with a service account token from the
// worker's environment, or from a file the environment names. Each secret is one Password item:
// its title is the secret's name, its value the item's built-in concealed `password` field.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { createClient, ItemCategory, ItemFieldType } from "@1password/sdk";
import type { Client, ItemField } from "@1password/sdk";
import { Config, Effect, Layer, Option, Redacted } from "effect";

import { OnePassword, StoreFailed, storeOver } from "./store.ts";
import type { Port, TokenState } from "./store.ts";

/** The field that holds the value: a Password item's own. */
const FIELD = "password";

const NOTES =
  "Kept by iii's secrets worker through the onepassword worker. Change the value with secrets::set: a rotation makes a new item and deletes this one.";

const valueField = (value: string): ItemField => ({
  fieldType: ItemFieldType.Concealed,
  id: FIELD,
  title: FIELD,
  value,
});

/** The part of the SDK's client the worker uses. */
export interface SdkClient {
  readonly items: Pick<Client["items"], "create" | "delete" | "get" | "list">;
  readonly vaults: Pick<Client["vaults"], "list">;
}

/** The worker's view of a signed-in client. */
export const portOver = (client: SdkClient): Port => ({
  create: async ({ tags, title, value, vaultId }) => {
    const item = await client.items.create({
      category: ItemCategory.Password,
      fields: [valueField(value)],
      notes: NOTES,
      tags: [...tags],
      title,
      vaultId,
    });
    return item.id;
  },
  items: async (vaultId) => {
    const listed = await client.items.list(vaultId, {
      type: "ByState",
      content: { active: true, archived: true },
    });
    return listed.map((item) => ({
      createdAt: item.createdAt.getTime(),
      id: item.id,
      tags: item.tags,
      title: item.title,
      updatedAt: item.updatedAt.getTime(),
      vaultId: item.vaultId,
    }));
  },
  read: async (vaultId, itemId) => {
    const item = await client.items.get(vaultId, itemId);
    return {
      tags: item.tags,
      value: item.fields.find((field) => field.id === FIELD)?.value,
    };
  },
  remove: async (vaultId, itemId) => {
    await client.items.delete(vaultId, itemId);
  },
  vaults: async () => {
    const listed = await client.vaults.list();
    return listed.map(({ id, title }) => ({ id, title }));
  },
});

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

/** The token, or why there is none. */
export type TokenRead =
  | { readonly token: string }
  | { readonly problem: "token_missing" | "token_file_exposed" };

/**
 * The token, read now: `OP_SERVICE_ACCOUNT_TOKEN`, else the first line of the file
 * `OP_SERVICE_ACCOUNT_TOKEN_FILE` names. That file is used only while no other user may read it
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

/**
 * The store, signed in with the service account token (see `tokenFrom`). The token comes from
 * the environment or a file only: never from settings, and never from the secrets worker whose
 * values this worker keeps. Without one the worker still starts, every call answers that the
 * token is missing, and a token file that appears later is picked up on the next call.
 */
export const layer = (version: string) =>
  Layer.effect(
    OnePassword,
    Effect.gen(function* signIn() {
      const given = yield* Config.option(
        Config.Redacted("OP_SERVICE_ACCOUNT_TOKEN")
      ).pipe(Effect.orElseSucceed(() => Option.none<Redacted.Redacted>()));
      const file = yield* Config.option(
        Config.String("OP_SERVICE_ACCOUNT_TOKEN_FILE")
      ).pipe(
        Effect.map(Option.filter((named) => named.trim() !== "")),
        Effect.orElseSucceed(() => Option.none<string>())
      );
      const read = tokenFrom(given, file);
      // The token the cached client signed in with: a different one now means sign in again.
      let signedInWith: string | undefined;
      const connect =
        Option.isNone(given) && Option.isNone(file)
          ? undefined
          : async () => {
              const now = read();
              if ("problem" in now) {
                throw new StoreFailed({ kind: now.problem });
              }
              signedInWith = now.token;
              return portOver(
                await createClient({
                  auth: now.token,
                  integrationName: "iii onepassword worker",
                  integrationVersion: version,
                })
              );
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
    })
  );
