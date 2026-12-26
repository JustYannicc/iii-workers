// Whom a presentation is shared with: each address says in the line what is odd about it. Comments have
// theirs in runs.test.ts.
import assert from "node:assert/strict";

import type { FunctionSpec } from "iii-effect/contract";
import { unmarkedAddresses } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

/** Which addresses of these calls the line does not say to be odd when a letter of them is. */
const unmarked = async <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: { readonly line: (input: I) => string },
  calls: readonly NoInfer<I>[],
  hosts: readonly string[] = []
) =>
  await unmarkedAddresses<I, O, E>({
    calls,
    contract,
    hosts,
    lineOf: async (input) => await Promise.resolve(describe.line(input)),
  });

test("whom a presentation is shared with is said with what is odd about the address", async () => {
  const deck = { presentation_id: "deck1", role: "editor" } as const;
  assert.deepEqual(
    await unmarked(
      contracts.sharePresentation,
      contracts.describeSharePresentation,
      [
        { ...deck, email: "bo@example.com", type: "user" },
        { ...deck, domain: "example.com", type: "domain" },
      ],
      ["domain"]
    ),
    []
  );
  assert.match(
    contracts.describeSharePresentation.line({ ...deck, type: "anyone" }),
    / with anyone with the link \(anyone\) as editor/u
  );
});
