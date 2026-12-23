// The person at 1Password's prompt, for the tests that start a real reading process. The account's
// name says how they behave.
import { pbkdf2 } from "node:crypto";
import { once } from "node:events";
import { setTimeout } from "node:timers/promises";

import { DesktopSessionExpiredError } from "@1password/sdk";

import type { Unlock } from "../../src/reader.ts";
import { account } from "./account.ts";

export const standIn: Unlock = async (name) => {
  const locked = new DesktopSessionExpiredError("locked");
  if (locked instanceof DesktopSessionExpiredError) {
    throw new TypeError("the SDK would ask the person again by itself");
  }
  if (name === "is busy") {
    // As a call into 1Password's library that is still open, for far longer than a test takes.
    pbkdf2("p", "s", 500_000_000, 32, "sha512", () => {
      // Never reached.
    });
  }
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
};
