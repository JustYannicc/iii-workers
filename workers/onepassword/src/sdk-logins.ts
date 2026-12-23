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
        ...item.fields.flatMap((field) => {
          const kind = kindOf(field);
          return kind === undefined ? [] : [{ kind, value: field.value }];
        }),
        { kind: "note", value: item.notes },
      ],
    };
  },
});
