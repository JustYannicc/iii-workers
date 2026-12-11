// What the port asks of 1Password's SDK, over a stand-in client: the item it creates, and that a
// new value replaces only the password field.
import assert from "node:assert/strict";
import { test } from "node:test";

import { ItemCategory, ItemFieldType, VaultType } from "@1password/sdk";
import type { Item, ItemCreateParams } from "@1password/sdk";

import { portOver } from "../src/sdk.ts";
import type { SdkClient } from "../src/sdk.ts";

const standIn = () => {
  const items = new Map<string, Item>();
  const created: ItemCreateParams[] = [];
  const at = (vaultId: string, itemId: string) => {
    const item = items.get(itemId);
    if (item?.vaultId !== vaultId) {
      throw new Error("resource not found");
    }
    return item;
  };
  const client: SdkClient = {
    items: {
      create: async (params) => {
        created.push(params);
        const item: Item = {
          category: params.category,
          createdAt: new Date(0),
          fields: params.fields ?? [],
          files: [],
          id: `i${items.size + 1}`,
          notes: params.notes ?? "",
          sections: params.sections ?? [],
          tags: params.tags ?? [],
          title: params.title,
          updatedAt: new Date(0),
          vaultId: params.vaultId,
          version: 1,
          websites: [],
        };
        items.set(item.id, item);
        return await Promise.resolve(item);
      },
      delete: async (vaultId, itemId) => {
        at(vaultId, itemId);
        items.delete(itemId);
        await Promise.resolve();
      },
      get: async (vaultId, itemId) =>
        await Promise.resolve(at(vaultId, itemId)),
      put: async (item) => {
        const next = { ...item, version: item.version + 1 };
        items.set(item.id, next);
        return await Promise.resolve(next);
      },
    },
    vaults: {
      list: async () =>
        await Promise.resolve([
          {
            activeItemCount: 0,
            attributeVersion: 1,
            contentVersion: 1,
            createdAt: new Date(0),
            description: "",
            id: "v1",
            title: "Secrets",
            updatedAt: new Date(0),
            vaultType: VaultType.UserCreated,
          },
        ]),
    },
  };
  return { created, items, port: portOver(client) };
};

await test("a secret is a Password item: its name the title, its value the concealed password field", async () => {
  const { created, port } = standIn();
  const id = await port.create({
    tags: ["iii-secret"],
    title: "OPENAI_API_KEY",
    value: "v",
    vaultId: "v1",
  });
  assert.equal(id, "i1");
  const [params] = created;
  assert.equal(params?.category, ItemCategory.Password);
  assert.equal(params?.title, "OPENAI_API_KEY");
  assert.deepEqual(params?.tags, ["iii-secret"]);
  assert.deepEqual(params?.fields, [
    {
      fieldType: ItemFieldType.Concealed,
      id: "password",
      title: "password",
      value: "v",
    },
  ]);
  assert.deepEqual(await port.read("v1", id), {
    tags: ["iii-secret"],
    value: "v",
  });
  assert.deepEqual(await port.vaults(), [{ id: "v1", title: "Secrets" }]);
});

await test("a new value replaces the password field and keeps every other field", async () => {
  const { items, port } = standIn();
  const id = await port.create({
    tags: [],
    title: "A",
    value: "old",
    vaultId: "v1",
  });
  const item = items.get(id);
  assert.ok(item !== undefined);
  const note = {
    fieldType: ItemFieldType.Text,
    id: "note",
    title: "note",
    value: "kept",
  };
  items.set(id, { ...item, fields: [note, ...item.fields] });
  await port.write("v1", id, "new");
  const fields = items.get(id)?.fields ?? [];
  assert.deepEqual(
    fields.map((field) => [field.id, field.value]),
    [
      ["note", "kept"],
      ["password", "new"],
    ]
  );
  await port.remove("v1", id);
  await assert.rejects(port.read("v1", id), /resource not found/u);
});
