// What the port asks of 1Password's SDK, over a stand-in client: the item it creates, reads and
// deletes; and where the service account token is read from.
import assert from "node:assert/strict";
import {
  chmodSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  AutofillBehavior,
  ItemCategory,
  ItemFieldType,
  ItemState,
  VaultType,
} from "@1password/sdk";
import type { Item, ItemCreateParams } from "@1password/sdk";
import { Option, Redacted } from "effect";
import { test } from "vitest";

import { portOver } from "../src/sdk.ts";
import type { SdkClient } from "../src/sdk.ts";
import { tokenFrom } from "../src/token.ts";

const standIn = () => {
  const items = new Map<string, Item>();
  const archived = new Set<string>();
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
      list: async (vaultId, ...filters) => {
        if (filters.length > 0) {
          assert.deepEqual(filters, [
            { type: "ByState", content: { active: true, archived: true } },
          ]);
        }
        return await Promise.resolve(
          [...items.values()].flatMap((item) =>
            item.vaultId === vaultId &&
            (filters.length > 0 || !archived.has(item.id))
              ? [
                  {
                    ...item,
                    state: archived.has(item.id)
                      ? ItemState.Archived
                      : ItemState.Active,
                  },
                ]
              : []
          )
        );
      },
      get: async (vaultId, itemId) =>
        await Promise.resolve(at(vaultId, itemId)),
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
  return { archived, created, items, port: portOver(client) };
};

test("a secret is a Password item: its name the title, its value the concealed password field", async () => {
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
  assert.deepEqual(await port.items("v1"), [
    {
      createdAt: 0,
      id,
      tags: ["iii-secret"],
      title: "OPENAI_API_KEY",
      updatedAt: 0,
      vaultId: "v1",
    },
  ]);
  assert.deepEqual(await port.read("v1", id), {
    tags: ["iii-secret"],
    value: "v",
  });
  assert.deepEqual(await port.vaults(), [{ id: "v1", title: "Secrets" }]);
});

test("a deleted item is gone", async () => {
  const { port } = standIn();
  const id = await port.create({
    tags: [],
    title: "A",
    value: "v",
    vaultId: "v1",
  });
  await port.remove("v1", id);
  await assert.rejects(port.read("v1", id), /resource not found/u);
});

test("the token comes from the environment, else the first line of an owner-only token file, read each time", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "onepassword-token-"));
  const missing = { problem: "token_missing" };
  try {
    const file = path.join(folder, "token");
    const fromFile = tokenFrom(Option.none(), Option.some(file));
    const write = (text: string) => {
      writeFileSync(file, text, { mode: 0o600 });
      chmodSync(file, 0o600);
    };
    // No file yet: no token. One put there later is read without a restart.
    assert.deepEqual(fromFile(), missing);
    write("ops_first\n");
    assert.deepEqual(fromFile(), { token: "ops_first" });
    write("  ops_second  \nignored\n");
    assert.deepEqual(fromFile(), { token: "ops_second" });
    write("\n");
    assert.deepEqual(fromFile(), missing);
    // The environment wins; a blank one does not count.
    const both = tokenFrom(
      Option.some(Redacted.make("ops_env")),
      Option.some(file)
    );
    assert.deepEqual(both(), { token: "ops_env" });
    const blank = tokenFrom(
      Option.some(Redacted.make("  ")),
      Option.some(file)
    );
    write("ops_file");
    assert.deepEqual(blank(), { token: "ops_file" });
    assert.deepEqual(tokenFrom(Option.none(), Option.none())(), missing);
    // A file other users may read is not used, whatever it holds.
    if (process.platform !== "win32") {
      chmodSync(file, 0o644);
      assert.deepEqual(fromFile(), { problem: "token_file_exposed" });
      chmodSync(file, 0o640);
      assert.deepEqual(fromFile(), { problem: "token_file_exposed" });
      chmodSync(file, 0o600);
      assert.deepEqual(fromFile(), { token: "ops_file" });
      // A folder others may write to: the file could be swapped.
      chmodSync(folder, 0o770);
      assert.deepEqual(fromFile(), { problem: "token_file_exposed" });
      chmodSync(folder, 0o700);
      // A symbolic link to a token file is not used either.
      const link = path.join(folder, "link");
      symlinkSync(file, link);
      assert.deepEqual(tokenFrom(Option.none(), Option.some(link))(), {
        problem: "token_file_exposed",
      });
    }
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
});

const site = (url: string, autofillBehavior: AutofillBehavior) => ({
  autofillBehavior,
  label: "website",
  url,
});
const field = (id: string, fieldType: ItemFieldType, value: string) => ({
  fieldType,
  id,
  title: id === "s" ? "sign in with" : id,
  value,
});

test("a website login keeps its own autofill setting, and only the fields of a sign-in", async () => {
  const { items, port } = standIn();
  const login: Item = {
    category: ItemCategory.Login,
    createdAt: new Date(0),
    fields: [
      field("username", ItemFieldType.Text, "sam"),
      field("password", ItemFieldType.Concealed, "p"),
      {
        ...field("c", ItemFieldType.Totp, "GEZDGNBV"),
        details: { content: { code: "424242" }, type: "Otp" },
      },
      {
        ...field("broken", ItemFieldType.Totp, "no seed"),
        details: { content: { errorMessage: "no code" }, type: "Otp" },
      },
      field("s", ItemFieldType.Text, "Google, sam"),
      field("pin", ItemFieldType.Concealed, "1234"),
    ],
    files: [],
    id: "l1",
    notes: "n",
    sections: [],
    tags: [],
    title: "Shop",
    updatedAt: new Date(0),
    vaultId: "v1",
    version: 1,
    websites: [
      site("https://a.example.com", AutofillBehavior.AnywhereOnWebsite),
      site("https://b.example.com", AutofillBehavior.ExactDomain),
      site("https://c.example.com", AutofillBehavior.Never),
    ],
  };
  items.set("l1", login);
  items.set("s1", { ...login, category: ItemCategory.Password, id: "s1" });
  const overview = {
    id: "l1",
    tags: [],
    title: "Shop",
    websites: [
      { reach: "site", url: "https://a.example.com" },
      { reach: "exact", url: "https://b.example.com" },
      { reach: "never", url: "https://c.example.com" },
    ],
  };
  assert.deepEqual(await port.logins?.("v1"), [overview]);
  assert.deepEqual(await port.openLogin?.("v1", "l1"), {
    ...overview,
    fields: [
      { kind: "username", value: "sam" },
      { kind: "password", value: "p" },
      { kind: "currentCode", value: "424242" },
      { kind: "signInWith", value: "Google, sam" },
      { kind: "note", value: "n" },
    ],
  });
  await assert.rejects(async () => await port.openLogin?.("v1", "s1"));
});

test("a key a person put there is read from its own kind's field, and a login is none", async () => {
  const { archived, items, port } = standIn();
  const item: Item = {
    category: ItemCategory.ApiCredentials,
    createdAt: new Date(0),
    fields: [
      field("credential", ItemFieldType.Concealed, "k"),
      field("hostname", ItemFieldType.Text, "api.example.com"),
      field("password", ItemFieldType.Concealed, "not this one"),
    ],
    files: [],
    id: "k1",
    notes: "n",
    sections: [],
    tags: [],
    title: "Notes API",
    updatedAt: new Date(0),
    vaultId: "v1",
    version: 1,
    websites: [],
  };
  items.set("k1", item);
  items.set("l1", { ...item, category: ItemCategory.Login, id: "l1" });
  const overview = { id: "k1", tags: [], title: "Notes API", websites: [] };
  assert.deepEqual(await port.keys?.("v1"), [overview]);
  assert.deepEqual(await port.openKey?.("v1", "k1"), {
    ...overview,
    value: "k",
    websites: ["api.example.com"],
  });
  await assert.rejects(async () => await port.openKey?.("v1", "l1"));
  // Archived since it was listed: the SDK still opens it by its id.
  archived.add("k1");
  assert.deepEqual(await port.keys?.("v1"), []);
  await assert.rejects(async () => await port.openKey?.("v1", "k1"));
});
