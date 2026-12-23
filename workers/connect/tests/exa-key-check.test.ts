// Exa's description against the answers Exa gives its check, an empty page read: which of them shows
// that a key works, which that it does not, and that no other one says anything against it.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { exa } from "../../exa/src/service.ts";
import { findAccount } from "../src/accounts.ts";
import { checkNow } from "../src/check.ts";
import { paste, row, stage } from "./proof-stage.ts";

// The status and body of POST https://api.exa.ai/contents with {}, as answered to a working key on
// 23 December 2026. The tags are Exa's (https://exa.ai/docs/admin/error-codes).
const TAKEN = {
  body: {
    error: 'Invalid request body | Validation error: Invalid input at "ids"',
    tag: "INVALID_REQUEST_BODY",
  },
  status: 400,
} as const;
/** The same call with a made-up key. */
const UNKNOWN = {
  body: { error: "Invalid API key.", tag: "INVALID_API_KEY" },
  status: 401,
} as const;

test("Exa's 400 for the missing ids connects a key, however it is worded, and its 401 links nothing", async () => {
  const { answers, asked, run } = stage();
  await run(
    Effect.gen(function* pasted() {
      answers.reply = UNKNOWN;
      assert.ok(Exit.isFailure(yield* Effect.exit(paste(exa.service))));
      answers.reply = TAKEN;
      yield* paste(exa.service);
      assert.deepEqual(asked, ["/contents", "/contents"]);
      const { account } = yield* row;
      assert.equal((yield* row).proof, "proved");
      answers.reply = {
        body: { ...TAKEN.body, error: "Worded otherwise." },
        status: 400,
      };
      yield* checkNow(yield* findAccount(exa.service.id, account));
      assert.equal((yield* row).proof, "proved");
    })
  );
});

test.each([
  { body: { ...TAKEN.body, tag: "INVALID_REQUEST" }, status: 400 },
  { body: { error: TAKEN.body.error }, status: 400 },
  { body: { results: [] }, status: 200 },
  { body: {}, status: 422 },
  { body: { tag: "RATE_LIMIT_EXCEEDED" }, status: 429 },
  { body: { tag: "SERVICE_OVERLOADED" }, status: 503 },
])(
  "any other answer of Exa's (%j) is a check that did not work, and nothing against the key, however often",
  async (reply) => {
    const { answers, run } = stage();
    await run(
      Effect.gen(function* otherwise() {
        answers.reply = TAKEN;
        yield* paste(exa.service);
        const { account } = yield* row;
        answers.reply = reply;
        for (const wait of ["6 hours", "10 minutes"] as const) {
          yield* TestClock.adjust(wait);
          yield* checkNow(yield* findAccount(exa.service.id, account));
          const after = yield* row;
          assert.equal(after.status, "connected");
          assert.equal(after.proof, "unreachable");
          assert.ok(after.proved_at !== undefined);
        }
      })
    );
  }
);

test("a working key Exa refuses later needs a new one", async () => {
  const { answers, run } = stage();
  await run(
    Effect.gen(function* revoked() {
      answers.reply = TAKEN;
      yield* paste(exa.service);
      const { account } = yield* row;
      answers.reply = UNKNOWN;
      yield* checkNow(yield* findAccount(exa.service.id, account));
      assert.equal((yield* row).status, "needs_sign_in");
    })
  );
});
