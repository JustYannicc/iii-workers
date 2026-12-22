// The store over 1Password's JavaScript SDK, signed in with a service account token from the
// worker's environment, or from a file the environment names. Each secret is one Password item:
// its title is the secret's name, its value the item's built-in concealed `password` field.

import {
  AutofillBehavior,
  createClient,
  ItemCategory,
  ItemFieldType,
} from "@1password/sdk";
import type { Client, Item, ItemField, ItemOverview } from "@1password/sdk";
import { Effect } from "effect";

import { FIELD, NOTES } from "./item.ts";
import { isSignInWith } from "./login-item.ts";
import type { LoginField, LoginOverview } from "./login-item.ts";
import type { Reach } from "./sites.ts";
import { StoreFailed } from "./store.ts";
import type { Port } from "./store.ts";
import { storeSignedIn, tokenSource } from "./token.ts";

const valueField = (value: string): ItemField => ({
  fieldType: ItemFieldType.Concealed,
  id: FIELD,
  title: FIELD,
  value,
});

const REACH = new Map<AutofillBehavior, Reach>([
  [AutofillBehavior.AnywhereOnWebsite, "site"],
  [AutofillBehavior.ExactDomain, "exact"],
]);

const loginOverview = (
  item: Pick<Item | ItemOverview, "id" | "tags" | "title" | "websites">
): LoginOverview => ({
  id: item.id,
  tags: item.tags,
  title: item.title,
  websites: item.websites.map(({ autofillBehavior, url }) => ({
    // A behaviour this worker does not know is one it must not widen.
    reach: REACH.get(autofillBehavior) ?? "never",
    url,
  })),
});

const kindOf = ({
  fieldType,
  id,
  title,
}: ItemField): LoginField["kind"] | undefined => {
  if (id === "username") {
    return "username";
  }
  if (id === FIELD) {
    return "password";
  }
  if (fieldType === ItemFieldType.Totp) {
    return "code";
  }
  return fieldType !== ItemFieldType.Concealed && isSignInWith(title)
    ? "signInWith"
    : undefined;
};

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
  logins: async (vaultId) => {
    const listed = await client.items.list(vaultId);
    return listed
      .filter(({ category }) => category === ItemCategory.Login)
      .map(loginOverview);
  },
  openLogin: async (vaultId, itemId) => {
    const item = await client.items.get(vaultId, itemId);
    if (item.category !== ItemCategory.Login) {
      throw new StoreFailed({ kind: "not_found" });
    }
    return {
      ...loginOverview(item),
      fields: [
        ...item.fields.flatMap((field) => {
          const kind = kindOf(field);
          return kind === undefined ? [] : [{ kind, value: field.value }];
        }),
        { kind: "note", value: item.notes },
      ],
    };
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

/** The variables a service account token comes from. */
export const SERVICE_ACCOUNT_TOKEN = {
  file: "OP_SERVICE_ACCOUNT_TOKEN_FILE",
  token: "OP_SERVICE_ACCOUNT_TOKEN",
};

/** The store over 1Password's SDK, signed in with the service account token. */
export const serviceAccountStore = (
  version: string,
  from: typeof SERVICE_ACCOUNT_TOKEN = SERVICE_ACCOUNT_TOKEN
) =>
  Effect.gen(function* signIn() {
    const source = yield* tokenSource(from);
    return storeSignedIn(
      source.read,
      source.named
        ? async (token) =>
            portOver(
              await createClient({
                auth: token,
                integrationName: "iii onepassword worker",
                integrationVersion: version,
              })
            )
        : undefined
    );
  });
