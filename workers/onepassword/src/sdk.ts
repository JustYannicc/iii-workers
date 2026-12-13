// The store over 1Password's JavaScript SDK, signed in with a service account token from the
// worker's environment, or from a file the environment names. Each secret is one Password item:
// its title is the secret's name, its value the item's built-in concealed `password` field.
import { readFileSync } from "node:fs";

import { createClient, ItemCategory, ItemFieldType } from "@1password/sdk";
import type { Client, ItemField } from "@1password/sdk";
import { Config, Effect, Layer, Option, Redacted } from "effect";

import { OnePassword, StoreFailed, storeOver } from "./store.ts";
import type { Port } from "./store.ts";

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
  readonly items: Pick<Client["items"], "create" | "delete" | "get">;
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

/**
 * The token, read now: `OP_SERVICE_ACCOUNT_TOKEN`, else the first line of the file
 * `OP_SERVICE_ACCOUNT_TOKEN_FILE` names. Undefined when neither holds one. Read each time it is
 * needed, so a file put there after the worker started, or replaced, is used without a restart.
 */
export const tokenFrom =
  (given: Option.Option<Redacted.Redacted>, file: Option.Option<string>) =>
  (): string | undefined => {
    const fromEnv = given.pipe(
      Option.map((token) => Redacted.value(token).trim()),
      Option.filter((token) => token !== ""),
      Option.getOrUndefined
    );
    if (fromEnv !== undefined || Option.isNone(file)) {
      return fromEnv;
    }
    try {
      const [line = ""] = readFileSync(file.value, "utf-8").split(/\r?\n/u);
      const token = line.trim();
      return token === "" ? undefined : token;
    } catch {
      return undefined;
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
        Effect.map(Option.filter((path) => path.trim() !== "")),
        Effect.orElseSucceed(() => Option.none<string>())
      );
      const token = tokenFrom(given, file);
      const connect =
        Option.isNone(given) && Option.isNone(file)
          ? undefined
          : async () => {
              const auth = token();
              if (auth === undefined) {
                throw new StoreFailed({ kind: "token_missing" });
              }
              return portOver(
                await createClient({
                  auth,
                  integrationName: "iii onepassword worker",
                  integrationVersion: version,
                })
              );
            };
      return storeOver(connect, () => token() !== undefined);
    })
  );
