// Exercise the page's read through a link, including the time after a sign-in ended.
import assert from "node:assert/strict";

import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";

import { accountAttemptLive } from "../src/attempts.ts";
import type { signIn } from "../src/contracts.ts";
import { signInLive } from "../src/functions.ts";
import { startPageLive } from "../src/routes.ts";
import { POSTED } from "./harness.ts";

export const expectWaiting = (attempt: string, service: string) =>
  Effect.gen(function* checkWaiting() {
    assert.deepEqual(yield* accountAttemptLive.handler({ attempt }), {
      service,
      state: "waiting",
    });
  });

export const posted = (input: typeof signIn.input.Type) =>
  Effect.gen(function* startFromLink() {
    const answer = yield* signInLive.handler(input);
    assert.deepEqual(Object.keys(answer).toSorted(), [
      "account",
      "attempt",
      "service",
      "url",
    ]);
    const { attempt, url, service } = answer;
    yield* expectWaiting(attempt, service);
    const query = Object.fromEntries(new URL(url).searchParams);
    const form = yield* startPageLive.handler({
      headers: {},
      query_params: query,
    });
    assert.ok(form.body.includes(attempt));
    const page = yield* startPageLive.handler({
      ...POSTED,
      query_params: query,
    });
    return { attempt, page, query };
  });

export const expectEnded = (
  attempt: string,
  service: string,
  expected: { account: string } | { key: string }
) =>
  Effect.gen(function* checkEnded() {
    const answer = yield* accountAttemptLive.handler({ attempt });
    if ("account" in expected) {
      assert.deepEqual(answer, {
        account: expected.account,
        service,
        state: "done",
      });
    } else {
      assert.equal(answer.state, "failed");
      assert.ok(answer.reason.text.length > 0);
      assert.deepEqual(answer, {
        reason: { key: expected.key, text: answer.reason.text },
        service,
        state: "failed",
      });
    }
    const gone = { service: "", state: "gone" };
    assert.deepEqual(
      yield* accountAttemptLive.handler({ attempt: "unknown" }),
      gone
    );
    const now = yield* Clock.currentTimeMillis;
    yield* Effect.gen(function* after() {
      yield* TestClock.setTime(now + 9 * 60_000);
      assert.deepEqual(yield* accountAttemptLive.handler({ attempt }), answer);
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(yield* accountAttemptLive.handler({ attempt }), gone);
    }).pipe(Effect.provide(TestClock.layer()));
    return answer;
  });
