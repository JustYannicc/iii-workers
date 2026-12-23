// The person's Login items as 1Password's SDK gives them, whichever way it is signed in.
import { AutofillBehavior, ItemCategory, ItemFieldType } from "@1password/sdk";
import type { Client, Item, ItemField, ItemOverview } from "@1password/sdk";

import { StoreFailed } from "./failures.ts";
import { FIELD } from "./item.ts";
import { isSignInWith } from "./login-item.ts";
import type { LoginField, LoginOverview } from "./login-item.ts";
import type { Reach } from "./sites.ts";
import type { Port } from "./store.ts";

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

/** The field, when a sign-in has a use for it. */
const loginField = (field: ItemField): LoginField[] => {
  const { details, fieldType, id, title, value } = field;
  if (id === "username") {
    return [{ kind: "username", value }];
  }
  if (id === FIELD) {
    return [{ kind: "password", value }];
  }
  if (fieldType === ItemFieldType.Totp) {
    // 1Password makes the code, so its seed is not even looked at.
    const code = details?.type === "Otp" ? details.content.code : undefined;
    return code === undefined ? [] : [{ kind: "currentCode", value: code }];
  }
  return fieldType !== ItemFieldType.Concealed && isSignInWith(title)
    ? [{ kind: "signInWith", value }]
    : [];
};

/** The Login items a signed-in client reaches. */
export const loginsOver = (client: {
  readonly items: Pick<Client["items"], "get" | "list">;
}): Required<Pick<Port, "logins" | "openLogin">> => ({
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
        ...item.fields.flatMap(loginField),
        { kind: "note", value: item.notes },
      ],
    };
  },
});
