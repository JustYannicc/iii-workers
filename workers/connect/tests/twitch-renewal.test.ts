// Twitch says that a refresh token is over in its message, and calls it only a Bad Request: read
// through its own description (auth.renewal_refused), so a revoked sign-in is told to the person.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { service as twitch } from "../../twitch/src/service.ts";
import { findAccount } from "../src/accounts.ts";
import { checkNow } from "../src/check.ts";
import { isOAuth } from "../src/contracts.ts";
import { whyNot } from "../src/services.ts";
import { row, signIn, stage } from "./proof-stage.ts";

// https://dev.twitch.tv/docs/authentication/refresh-tokens/
const OVER = {
  body: {
    error: "Bad Request",
    message: "Invalid refresh token",
    status: 400,
  },
  status: 400,
} as const;

const { service } = twitch;

test.each([
  [OVER, "needs_sign_in"],
  [
    { ...OVER, body: { ...OVER.body, message: "missing client id" } },
    "connected",
  ],
  [{ body: OVER.body, status: 503 }, "connected"],
] as const)(
  "Twitch answering a renewal with %j leaves the account %s",
  async (reply, stands) => {
    assert.equal(whyNot(service), undefined);
    assert.ok(isOAuth(service));
    const { answers, run } = stage();
    answers.idToken = false;
    answers.tokenLasts = 3600;
    answers.reply = { body: { login: "person", user_id: "42" } };
    await run(
      Effect.gen(function* renewed() {
        yield* signIn(service);
        answers.tokenRefusal = reply;
        yield* TestClock.adjust("6 hours");
        yield* checkNow(yield* findAccount(service.id, "main"));
        assert.equal((yield* row).status, stands);
      })
    );
  }
);

test("the same field means nothing while signing in, and a description names one that can match", async () => {
  assert.ok(isOAuth(service));
  const { auth } = service;
  for (const refused of [
    { field: "error.message", values: ["Invalid refresh token"] },
    { field: "message", values: [] },
    { field: "message", values: [" "] },
  ]) {
    assert.ok(
      whyNot({ ...service, auth: { ...auth, renewal_refused: refused } }) !==
        undefined
    );
  }
  const { answers, run } = stage();
  answers.tokenRefusal = OVER;
  await run(
    Effect.gen(function* starting() {
      const failed = yield* signIn(service).pipe(Effect.flip);
      assert.match(failed.message, /did not complete the sign-in/u);
    })
  );
});
