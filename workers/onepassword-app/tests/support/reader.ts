// The reading process over the made-up account, for the tests that start a real one. The account's
// name says how the person behaves at 1Password's prompt.
import { once } from "node:events";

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
  return await Promise.resolve(account());
});
