// The keys a person put in the vault as 1Password's SDK gives them.
import { ItemCategory, ItemState } from "@1password/sdk";
import type { Client, Item, ItemOverview } from "@1password/sdk";

import { StoreFailed } from "./failures.ts";
import { openedKey } from "./key-item.ts";
import type { KeyKind, KeyOverview } from "./key-item.ts";
import type { Port } from "./store.ts";

const KINDS = new Map<ItemCategory, KeyKind>([
  [ItemCategory.ApiCredentials, "api_credential"],
  [ItemCategory.Password, "password"],
]);

const overviewOf = (
  item: Pick<Item | ItemOverview, "id" | "tags" | "title" | "websites">
): KeyOverview => ({
  id: item.id,
  tags: item.tags,
  title: item.title,
  websites: item.websites.map(({ url }) => url),
});

/** The keys a signed-in client reaches. */
export const keysOver = (client: {
  readonly items: Pick<Client["items"], "get" | "list">;
}): Required<Pick<Port, "keys" | "openKey">> => {
  const active = async (vaultId: string) => {
    const listed = await client.items.list(vaultId);
    return listed.filter(
      ({ category, state }) => KINDS.has(category) && state === ItemState.Active
    );
  };
  return {
    keys: async (vaultId) => {
      const listed = await active(vaultId);
      return listed.map(overviewOf);
    },
    openKey: async (vaultId, itemId) => {
      // An item opened by its id does not say that it is archived; the listing does.
      const listed = await active(vaultId);
      if (!listed.some(({ id }) => id === itemId)) {
        throw new StoreFailed({ kind: "not_found" });
      }
      const item = await client.items.get(vaultId, itemId);
      const kind = KINDS.get(item.category);
      if (kind === undefined) {
        throw new StoreFailed({ kind: "not_found" });
      }
      return openedKey(kind, overviewOf(item), item.fields);
    },
  };
};
