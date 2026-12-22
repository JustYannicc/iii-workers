// Exercise the page's read through a link, including the time after a sign-in ended.
import assert from "node:assert/strict";

import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { Parser } from "htmlparser2";

import { accountAttemptLive } from "../src/attempts.ts";
import type { signIn } from "../src/contracts.ts";
import { signInLive } from "../src/functions.ts";
import type { PageResponse } from "../src/pages.ts";
import { callbackPageLive, startPageLive } from "../src/routes.ts";
import { POSTED, PUBLIC_URL } from "./harness.ts";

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
    const fields = new URLSearchParams();
    new Parser({
      onopentag(tag, attrs) {
        if (
          tag === "input" &&
          attrs.type === "hidden" &&
          attrs.name !== undefined
        ) {
          fields.append(attrs.name, attrs.value ?? "");
        }
      },
    }).end(form.body);
    assert.equal(fields.get("track"), attempt);
    assert.equal(fields.get("client_ref"), input.client_ref ?? null);
    const body = fields.toString();
    const page = yield* startPageLive.handler({
      ...POSTED,
      headers: { ...POSTED.headers, "content-length": String(body.length) },
      query_params: {},
      request_body: {
        text: async () => {
          await Promise.resolve();
          return body;
        },
      },
    });
    return { attempt, page, query };
  });

export const expectEnded = (
  attempt: string,
  service: string,
  expected: { account: string } | { key: string; redirect_uri?: string }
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
      const { key, ...details } = expected;
      assert.deepEqual(answer, {
        reason: { key, text: answer.reason.text },
        ...details,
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

/**
 * What the person sees after the callback: it always leaves the address that
 * holds the provider's code and state for one that names the attempt alone, as a browser follows it.
 */
export const landed = (page: PageResponse) => {
  const url = URL.parse(page.headers.location ?? "", PUBLIC_URL);
  return page.status_code === 302 && url?.pathname === "/connect/callback"
    ? callbackPageLive.handler({
        headers: {},
        query_params: Object.fromEntries(url.searchParams),
      })
    : Effect.succeed(page);
};
