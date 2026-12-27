// Every value in the lines a person approves is written out whole.
import assert from "node:assert/strict";

import { saidRaw } from "person-approval/testing";
import { test } from "vitest";

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: {
      "google-photos::prints::order": [
        {
          item_ids: ["item-1"],
          max_total: {
            amount: 2550,
            currency: "EUR",
          },
          product: "prints",
        },
      ],
      "google-photos::sharing::share": [
        {
          item_ids: ["i1", "i2"],
          with: ["ada@example.com"],
        },
      ],
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
