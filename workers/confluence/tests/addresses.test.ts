// Who is invited and where a link leads: an address with a letter of another alphabet says so.
import assert from "node:assert/strict";

import type { Example } from "atlassian/testing";
import { unmarkedAddresses } from "person-approval/testing";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { examples } from "./examples.ts";

const NONE = "no call has an address";
/** A line as `unmarkedAddresses` asks for it. */
const answered = async (line: string | undefined) =>
  await Promise.resolve(line ?? "");

test("every address in a call is said with what is odd about it", async () => {
  const each = Object.entries<Example | readonly Example[]>(examples);
  const found = await Promise.all(
    each.map(async ([key, example]) => {
      const id = `confluence::${key}`;
      const contract =
        functions.contracts.find((one) => one.id === id) ?? assert.fail(id);
      return await unmarkedAddresses({
        calls: [example].flat().map(({ call }) => call),
        contract,
        lineOf: async (input) => await answered(functions.lineOf(id, input)),
      });
    })
  );
  assert.deepEqual(
    found.flat().filter((problem) => !problem.endsWith(NONE)),
    []
  );
  assert.deepEqual(
    each
      .filter((_, at) => found[at]?.length === 0)
      .map(([key]) => key)
      .toSorted(),
    ["api::create-smart-link", "api::invite-by-email"]
  );
});

test("several people invited by mail stand one after the other, the odd ones with a word", () => {
  assert.equal(
    functions.lineOf("confluence::api::invite-by-email", {
      body: {
        emails: [
          "ada@example.com",
          "grace@ex\u0430mple.com",
          "u@ex\u00E4mple.com",
        ],
      },
    }),
    'INVITE people to the whole Confluence site, by mail. It may cost a licence for each: to "ada@example.com", "grace@ex\u0430mple.com" (CYRILLIC \u0430), "u@ex\u00E4mple.com" (with \u00E4). As default account'
  );
});
