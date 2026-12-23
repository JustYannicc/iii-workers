// The reading process over the made-up account, for the tests that start a real one. The account's
// name says how the person behaves at 1Password's prompt.
import { once } from "node:events";
import { setTimeout } from "node:timers/promises";

import { serveParent } from "../../src/reader.ts";
import { account } from "./account.ts";

serveParent(async (name) => {
  if (name === "declines") {
    throw new Error("authorization prompt dismissed");
  }
  if (name === "is away") {
    // Never answered: the prompt stays open.
    await once(new EventTarget(), "answer");
  }
  const reads = account();
  if (name !== "is slow") {
    return await Promise.resolve(reads);
  }
  // Slow only with one login, and only once it was listed.
  const seen = new Set<string>();
  return {
    ...reads,
    items: {
      ...reads.items,
      get: async (vaultId, id) => {
        if (id === "bank" && seen.has(id)) {
          await setTimeout(600);
        }
        seen.add(id);
        return await reads.items.get(vaultId, id);
      },
    },
  };
});
