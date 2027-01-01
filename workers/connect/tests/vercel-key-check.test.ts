import assert from "node:assert/strict";

import { Effect } from "effect";
import { test } from "vitest";

import { vercel } from "../../vercel/src/service.ts";
import { findAccount } from "../src/accounts.ts";
import { checkNow } from "../src/check.ts";
import { wordsFor } from "../ui/src/failure-words.ts";
import { paste, row, stage } from "./proof-stage.ts";

// GET /v2/user with a made-up token. Keep the same code and message for a permission denial.
const forbidden = { code: "forbidden", message: "Not authorized" };
const invalid = { ...forbidden, invalidToken: true };

test.each([
  {
    error: invalid,
    expected: "Vercel refused the key. Check it was copied whole.",
  },
  {
    error: forbidden,
    expected:
      "Vercel does not let this key ask whose it is (HTTP 403). This is the check, not necessarily your key.",
  },
] as const)(
  "what a Vercel 403 says about a pasted key ($error)",
  async ({ error, expected }) => {
    const { answers, asked, run } = stage();
    answers.reply = { body: { error }, status: 403 };
    const failure = await run(Effect.flip(paste(vercel.service)));
    assert.deepEqual(asked, ["/v2/user"]);
    assert.equal(wordsFor(failure, vercel.service.name), expected);
  }
);

test("a linked Vercel token needs replacing when the identity check reports it invalid", async () => {
  const { answers, run } = stage();
  await run(
    Effect.gen(function* revoked() {
      answers.reply = {
        body: { user: { email: "sam@example.com", id: "sam" } },
      };
      yield* paste(vercel.service);
      const { account } = yield* row;
      answers.reply = { body: { error: invalid }, status: 403 };
      yield* checkNow(yield* findAccount(vercel.service.id, account));
      assert.equal((yield* row).status, "needs_sign_in");
    })
  );
});
