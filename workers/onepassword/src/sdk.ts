// The store over 1Password's JavaScript SDK, signed in with a service account token from the
// worker's environment. Each secret is one Password item: its title is the secret's name, its
// value the item's built-in concealed `password` field.
import { createClient, ItemCategory, ItemFieldType } from "@1password/sdk";
import type { Client, ItemField } from "@1password/sdk";
import { Config, Effect, Layer, Option, Redacted } from "effect";

import { OnePassword, storeOver } from "./store.ts";
import type { Port } from "./store.ts";

/** The field that holds the value: a Password item's own. */
const FIELD = "password";

const NOTES =
  "Kept by iii's secrets worker through the onepassword worker. Change the value with secrets::set, or it is overwritten on the next rotation.";

const valueField = (value: string): ItemField => ({
  fieldType: ItemFieldType.Concealed,
  id: FIELD,
  title: FIELD,
  value,
});

/** The part of the SDK's client the worker uses. */
export interface SdkClient {
  readonly items: Pick<Client["items"], "create" | "delete" | "get" | "put">;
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
  write: async (vaultId, itemId, value) => {
    const item = await client.items.get(vaultId, itemId);
    const kept = item.fields.filter((field) => field.id !== FIELD);
    await client.items.put({ ...item, fields: [...kept, valueField(value)] });
  },
});

/**
 * The store, signed in with `OP_SERVICE_ACCOUNT_TOKEN`. The token comes from the environment
 * only: never from settings, and never from the secrets worker whose values this worker keeps.
 * Without it the worker still starts, and every call answers that the token is missing.
 */
export const layer = (version: string) =>
  Layer.effect(
    OnePassword,
    Effect.gen(function* signIn() {
      const token = yield* Config.option(
        Config.Redacted("OP_SERVICE_ACCOUNT_TOKEN")
      ).pipe(Effect.orElseSucceed(() => Option.none<Redacted.Redacted>()));
      const connect = token.pipe(
        Option.filter((given) => Redacted.value(given).trim() !== ""),
        Option.map(
          (given) => async () =>
            portOver(
              await createClient({
                auth: Redacted.value(given).trim(),
                integrationName: "iii onepassword worker",
                integrationVersion: version,
              })
            )
        ),
        Option.getOrUndefined
      );
      return storeOver(connect);
    })
  );
