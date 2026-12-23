// A made-up 1Password account, in the shapes 1Password's SDK answers with.
import {
  AutofillBehavior,
  ItemCategory,
  ItemFieldType,
  ItemState,
  VaultType,
} from "@1password/sdk";
import type { Item, ItemField } from "@1password/sdk";

import type { Reads } from "../../src/reader.ts";

export const PASSWORD = "s3cr3t-password-canary";
export const SEED = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

const field = (
  id: string,
  fieldType: ItemFieldType,
  value: string,
  title = id
): ItemField => ({ fieldType, id, title, value });
const username = field("username", ItemFieldType.Text, "sam@example.com");

const item = (
  id: string,
  title: string,
  given: Partial<Item> & { readonly site: string }
): Item => {
  const { site, ...more } = given;
  return {
    category: ItemCategory.Login,
    createdAt: new Date(0),
    fields: [
      username,
      field("password", ItemFieldType.Concealed, PASSWORD),
      {
        ...field("otp", ItemFieldType.Totp, SEED),
        details: { content: { code: "424242" }, type: "Otp" },
      },
    ],
    files: [],
    id,
    notes: "a note with recovery-code-canary",
    sections: [],
    tags: [],
    title,
    updatedAt: new Date(0),
    vaultId: "private",
    version: 1,
    websites: [
      {
        autofillBehavior: AutofillBehavior.AnywhereOnWebsite,
        label: "website",
        url: site,
      },
    ],
    ...more,
  };
};

const items: readonly Item[] = [
  item("sam", "Shop", { site: "https://shop.example.com/login" }),
  // 1Password's own "Sign in with" field is of a type the SDK does not know.
  item("google", "Shop with Google", {
    fields: [field("sso", ItemFieldType.Unsupported, "", "sign in with")],
    site: "https://shop.example.com",
    vaultId: "family",
  }),
  item("bank", "Bank", { site: "https://bank.example.net" }),
  item("ann", "Bank of Ann", {
    fields: [field("password", ItemFieldType.Concealed, "anns-password")],
    site: "https://bank.example.net",
  }),
  // The process that lists it says which one it is.
  item("pid", `${process.pid}`, { site: "https://process.example.org" }),
  item("card", "Card", {
    category: ItemCategory.CreditCard,
    site: "https://shop.example.com",
  }),
];

const vault = (id: string) => ({
  activeItemCount: 1,
  attributeVersion: 1,
  contentVersion: 1,
  createdAt: new Date(0),
  description: "",
  id,
  title: id,
  updatedAt: new Date(0),
  vaultType: VaultType.Personal,
});

/** The account once it is unlocked, and which items were opened. `gone`: listed, but not there. */
export const account = (opened: string[] = [], gone = ""): Reads => ({
  items: {
    get: async (vaultId, id) => {
      const found = items.find(
        (one) => one.id === id && one.vaultId === vaultId && id !== gone
      );
      if (found === undefined) {
        throw new Error("resource not found");
      }
      opened.push(id);
      return await Promise.resolve(found);
    },
    list: async (vaultId) => {
      if (vaultId === "broken") {
        throw new Error("no access");
      }
      return await Promise.resolve(
        items.flatMap((one) =>
          one.vaultId === vaultId ? [{ ...one, state: ItemState.Active }] : []
        )
      );
    },
  },
  vaults: {
    list: async () =>
      await Promise.resolve(["private", "family", "broken"].map(vault)),
  },
});
