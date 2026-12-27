// Every value in the lines a person approves is written out whole.
import assert from "node:assert/strict";

import { saidRaw } from "person-approval/testing";
import { test } from "vitest";

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: {
      "aws::script::run": [
        {
          account: "work",
          account_name: "shop-prod",
          arguments: {
            code: "print(1)",
            region: "x",
          },
          aws_account_id: "111122223333",
          expires: "2026-12-13T12:30:00.000Z",
          production: true,
          quote: "4f1c2a9e-1111-4222-8333-444455556666",
          region: "us-east-1",
          role: "ReadOnly",
        },
      ],
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
