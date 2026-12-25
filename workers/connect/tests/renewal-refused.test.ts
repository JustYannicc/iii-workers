// A token endpoint that answers a renewal with a 403 naming no OAuth error: a firewall or a proxy may
// have sent it. How the account stands is in check-rule.test.ts; here is what happens meanwhile. It is
// asked once, not again until five minutes later, whoever wants the token; each of them is told the
// service is unavailable, never to sign in again; and a restart does not forget the first refusal.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { findAccount } from "../src/accounts.ts";
import { checkNow, retryChecks } from "../src/check.ts";
import type { Service } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { paste, row, search, signIn, signsIn, stage } from "./proof-stage.ts";

const BARE = { status: 403 } as const;
const HOUR = 3_600_000;

/** What a request that needs the token now ends in: its status, or the failure's name and reason. */
const ask = (service: Service) =>
  requestLive
    .handler({ method: "GET", path: "/v1/thing", service: service.id })
    .pipe(
      Effect.match({
        onFailure: ({ _tag }) => _tag,
        onSuccess: ({ status }) => String(status),
      })
    );

const machine: Service = {
  ...search,
  api: { base_url: search.api.base_url },
  auth: {
    token_endpoint: "https://search.example.com/token",
    type: "client_credentials",
  },
};

const KINDS = {
  "a client that gets its own tokens": {
    connect: paste(machine, "made-up-secret", "made-up-client").pipe(
      Effect.asVoid
    ),
    service: machine,
  },
  "a sign-in": { connect: signIn().pipe(Effect.asVoid), service: signsIn },
} as const;

for (const [kind, { connect, service }] of Object.entries(KINDS)) {
  test(`${kind}: 20 requests at once and a check are one renewal, all unavailable, and the next is five minutes later`, async () => {
    const { answers, asked, run, tokensAsked } = stage();
    answers.tokenLasts = 3600;
    await run(
      Effect.gen(function* meanwhile() {
        yield* connect;
        const { account } = yield* row;
        yield* TestClock.adjust("2 hours");
        answers.tokenRefusal = BARE;
        asked.length = 0;
        const before = tokensAsked();
        const got = yield* Effect.all(
          Array.from({ length: 20 }, () => ask(service)),
          { concurrency: "unbounded" }
        );
        assert.deepEqual(new Set(got), new Set(["ServiceUnavailable"]));
        assert.equal(tokensAsked(), before + 1);
        yield* TestClock.adjust("299 seconds");
        yield* checkNow(yield* findAccount(service.id, account));
        yield* retryChecks("timer");
        assert.equal(yield* ask(service), "ServiceUnavailable");
        assert.equal(tokensAsked(), before + 1);
        const waiting = yield* row;
        assert.equal(waiting.status, "connected");
        assert.equal(waiting.check_pending, true);
        assert.match(waiting.last_error ?? "", /asked once more/u);
        // By itself, at the fifth minute, once.
        yield* TestClock.adjust("1 second");
        yield* retryChecks("timer");
        assert.equal(tokensAsked(), before + 2);
        const red = yield* row;
        assert.equal(red.status, "connected");
        assert.equal(red.proof, "refused");
        assert.match(red.last_error ?? "", /keeps refusing to renew/u);
        assert.equal(yield* ask(service), "ServiceUnavailable");
        assert.equal(tokensAsked(), before + 2);
        // The sign-in is kept: asked again by itself within the hour, and fine once it is renewed.
        yield* TestClock.adjust("59 minutes");
        yield* retryChecks("timer");
        assert.equal(tokensAsked(), before + 2);
        assert.deepEqual(asked, [], "nothing was sent without a token");
        answers.tokenRefusal = undefined;
        yield* TestClock.adjust("1 minute");
        yield* retryChecks("timer");
        assert.equal(tokensAsked(), before + 3);
        const again = yield* row;
        assert.equal(again.proof, "proved");
        assert.equal(again.last_error, undefined);
      })
    );
  });

  test(`${kind}: with the clock set back a day after a refusal, the next one waits five minutes, not a day`, async () => {
    const { answers, run, tokensAsked } = stage();
    answers.tokenLasts = 3600;
    await run(
      Effect.gen(function* setBack() {
        yield* connect;
        yield* TestClock.adjust("26 hours");
        answers.tokenRefusal = BARE;
        assert.equal(yield* ask(service), "ServiceUnavailable");
        // An hour after its token ran out, as before.
        yield* TestClock.setTime(2 * HOUR);
        const before = tokensAsked();
        assert.equal(yield* ask(service), "ServiceUnavailable");
        assert.equal(tokensAsked(), before + 1);
        assert.equal((yield* row).proof, "unreachable");
        answers.tokenRefusal = undefined;
        yield* TestClock.adjust("299 seconds");
        assert.equal(yield* ask(service), "ServiceUnavailable");
        assert.equal(tokensAsked(), before + 1);
        yield* TestClock.adjust("1 second");
        assert.equal(yield* ask(service), "200");
        assert.equal(tokensAsked(), before + 2);
      })
    );
  });

  test(`${kind}: one that is renewed at the second look works on, and starts over`, async () => {
    const { answers, run, tokensAsked } = stage();
    answers.tokenLasts = 3600;
    await run(
      Effect.gen(function* passed() {
        yield* connect;
        yield* TestClock.adjust("2 hours");
        answers.tokenRefusal = BARE;
        yield* ask(service);
        answers.tokenRefusal = undefined;
        yield* TestClock.adjust("5 minutes");
        const before = tokensAsked();
        assert.equal(yield* ask(service), "200");
        assert.equal(tokensAsked(), before + 1);
        const after = yield* findAccount(service.id, (yield* row).account);
        assert.equal(after.first_no, undefined);
        assert.equal(after.last_error, undefined);
        assert.equal(after.check_retry, undefined);
      })
    );
  });
}

test("a renewal refused in the last minutes of a token is not asked for by every request, and is again once it ran out", async () => {
  const { answers, run, tokensAsked } = stage();
  answers.tokenLasts = 3600;
  await run(
    Effect.gen(function* lastMinutes() {
      yield* signIn();
      yield* TestClock.adjust("59 minutes");
      answers.tokenRefusal = BARE;
      const before = tokensAsked();
      for (let each = 0; each < 5; each += 1) {
        assert.equal(yield* ask(signsIn), "200");
        yield* TestClock.adjust("5 seconds");
      }
      assert.equal(tokensAsked(), before + 1);
      const { account } = yield* row;
      assert.equal(
        (yield* findAccount(signsIn.id, account)).first_no,
        undefined
      );
      yield* TestClock.setTime(HOUR);
      assert.equal(yield* ask(signsIn), "ServiceUnavailable");
      assert.equal(tokensAsked(), before + 2);
      assert.equal(
        (yield* findAccount(signsIn.id, account)).first_no?.of,
        "renewal_403"
      );
    })
  );
});

test("after a restart a renewal may be asked again, and sooner than five minutes is still the first", async () => {
  const { answers, run, tokensAsked } = stage();
  answers.tokenLasts = 3600;
  await run(
    Effect.gen(function* first() {
      yield* signIn();
      yield* TestClock.adjust("2 hours");
      answers.tokenRefusal = BARE;
      assert.equal(yield* ask(signsIn), "ServiceUnavailable");
    })
  );
  const before = tokensAsked();
  // Each run is a process of its own, with what the engine kept; its clock starts again at zero.
  await run(
    Effect.gen(function* again() {
      yield* TestClock.adjust("124 minutes");
      assert.equal(yield* ask(signsIn), "ServiceUnavailable");
      assert.equal(yield* ask(signsIn), "ServiceUnavailable");
      assert.equal(tokensAsked(), before + 1);
      assert.equal((yield* row).status, "connected");
      yield* TestClock.adjust("1 minute");
      assert.equal(yield* ask(signsIn), "ServiceUnavailable");
      assert.equal(tokensAsked(), before + 2);
      assert.equal((yield* row).proof, "refused");
    })
  );
});

test("a renewal refused for a scope ends no sign-in: the account stays connected and its tokens as they were", async () => {
  const { answers, run, tokensAsked, world } = stage();
  answers.tokenLasts = 3600;
  await run(
    Effect.gen(function* scope() {
      yield* signIn();
      yield* TestClock.adjust("2 hours");
      const before = tokensAsked();
      const kept = new Map(world.secrets);
      assert.ok(kept.size > 0);
      answers.tokenRefusal = { body: { error: "invalid_scope" }, status: 400 };
      assert.equal(yield* ask(signsIn), "ServiceUnavailable");
      assert.equal(tokensAsked(), before + 1);
      assert.equal((yield* row).status, "connected");
      assert.deepEqual(world.secrets, kept);
      answers.tokenRefusal = undefined;
      yield* TestClock.adjust("5 minutes");
      assert.equal(yield* ask(signsIn), "200");
    })
  );
});
