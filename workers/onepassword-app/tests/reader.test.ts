// What the reading process gives for a page, over a made-up account.
import assert from "node:assert/strict";

import { test } from "vitest";

import { readerOver } from "../src/reader.ts";
import { account, PASSWORD, SEED } from "./support/account.ts";

const SHOP = "https://shop.example.com";
const find = (origin = SHOP) =>
  ({ account: "Sam", op: "find", origin, version: "0" }) as const;
const release = (
  id: string,
  parts: readonly ("code" | "password" | "username")[],
  origin = SHOP
) => ({ id, op: "release", origin, parts }) as const;

test("the logins of every vault that name the site are listed, without a value, and no other item is opened", async () => {
  const opened: string[] = [];
  const answer = readerOver(async () => await Promise.resolve(account(opened)));
  const reply = await answer(find());
  assert.deepEqual(reply, {
    logins: [
      {
        id: "sam",
        parts: ["username", "password", "code"],
        title: "Shop",
        username: "sam@example.com",
      },
      { id: "google", parts: [], title: "Shop with Google" },
    ],
  });
  assert.deepEqual(
    opened.toSorted((a, b) => a.localeCompare(b)),
    ["google", "sam"]
  );
  const text = JSON.stringify(reply);
  for (const secret of [PASSWORD, SEED, "canary"]) {
    assert.equal(text.includes(secret), false);
  }
});

test("only a login it listed is released, only on a site the item names, and only what is asked", async () => {
  const answer = readerOver(async () => await Promise.resolve(account()));
  assert.deepEqual(await answer(release("sam", ["password"])), {
    problem: "ended",
  });
  await answer(find());
  assert.deepEqual(await answer(release("sam", ["password"])), {
    released: { password: PASSWORD },
  });
  // The site's password step may be on another of its hosts.
  assert.deepEqual(
    await answer(release("sam", ["username"], "https://id.example.com")),
    { released: { username: "sam@example.com" } }
  );
  // The code 1Password made, not one made here from its seed.
  assert.deepEqual(await answer(release("sam", ["code"])), {
    released: { code: "424242" },
  });
  const refused = [
    [release("bank", ["password"], "https://bank.example.net"), "not_for_page"],
    [release("sam", ["password"], "https://example.net"), "not_for_page"],
    [release("sam", ["password"], "http://shop.example.com"), "not_for_page"],
    [release("google", ["password"]), "part_missing"],
    [release("sam", []), "part_missing"],
  ] as const;
  const replies = await Promise.all(
    refused.map(async ([ask]) => await answer(ask))
  );
  assert.deepEqual(
    replies,
    refused.map(([, problem]) => ({ problem }))
  );
});

test("one process serves one page, and none that is not protected", async () => {
  let unlocks = 0;
  const unlock = async () => {
    unlocks += 1;
    return await Promise.resolve(account());
  };
  const plain = readerOver(unlock);
  assert.deepEqual(await plain(find("http://shop.example.com")), {
    problem: "page_not_safe",
  });
  assert.equal(unlocks, 0);
  const answer = readerOver(unlock);
  await answer(find());
  assert.deepEqual(await answer(find("https://bank.example.net")), {
    problem: "page_not_safe",
  });
  assert.equal(unlocks, 1);
});

test.each([
  ["1Password desktop application not found", "app_missing"],
  ["authorization prompt dismissed", "not_unlocked"],
])("%s: %s", async (message, problem) => {
  const answer = readerOver(
    async () => await Promise.reject(new Error(message))
  );
  assert.deepEqual(await answer(find()), { detail: message, problem });
});
