// What a finished sign-in leaves of an account's proof, whichever way it finished: after a restart,
// as the later of two, on an account shown as an error, or renamed at once. Its first check is asked
// for as it finishes, nothing of the sign-in before counts for it, and nothing said against that one
// stands. These services say in the token who signed in, so the sign-in itself proves nothing.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { onTestFinished, test, vi } from "vitest";

import { findAccount, services } from "../src/accounts.ts";
import { checkFirst, checkNow } from "../src/check.ts";
import type { OAuthService } from "../src/contracts.ts";
import { nextFirstCheck } from "../src/first-checks.ts";
import { renameAccountLive } from "../src/functions.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { callbackPageLive } from "../src/routes.ts";
import { SignIns } from "../src/sign-in.ts";
import { clientId } from "./id-token-provider.ts";
import { row, signsIn, stage } from "./proof-stage.ts";

const setUp = Effect.gen(function* setsUp() {
  yield* services.set(signsIn.id, signsIn);
  yield* operatorClients.set(signsIn.id, { client_id: clientId });
});

/** Starts a sign-in: the state its answer comes back with. */
const begin = (renew = false, service: OAuthService = signsIn) =>
  Effect.gen(function* begins() {
    const url = yield* (yield* SignIns).begin(
      service,
      "main",
      undefined,
      undefined,
      undefined,
      renew
    );
    return new URL(url).searchParams.get("state") ?? assert.fail(url);
  });

const finish = (state: string) =>
  SignIns.use((signIns) => signIns.finish({ code: "example", state }));

const stands = row.pipe(
  Effect.map(({ last_error: said, proof, proved_at: at, trouble }) => ({
    at,
    proof,
    said,
    trouble,
  }))
);
/** Connected, and nothing known of whether it works. */
const NEW = {
  at: undefined,
  proof: "checking",
  said: undefined,
  trouble: undefined,
};

/** The check asked for as a sign-in finished, made. */
const firstCheck = nextFirstCheck.pipe(Effect.flatMap(checkFirst));

const at = (minutes: number) => new Date(minutes * 60_000).toISOString();

/** An account that worked, and whose service has refused it since, twice. */
const refusedTwice = ({ answers }: ReturnType<typeof stage>) =>
  Effect.gen(function* refuses() {
    yield* finish(yield* begin());
    yield* firstCheck;
    answers.checks = { status: 403 };
    for (const _no of [1, 2]) {
      yield* TestClock.adjust("5 minutes");
      yield* checkNow(yield* findAccount(signsIn.id, "main"));
    }
    const { at: worked, proof, trouble } = yield* stands;
    assert.deepEqual(
      [worked, proof, trouble],
      [at(0), "refused", "access_missing"]
    );
    answers.checks = undefined;
  });

for (const [before, minutes] of [
  ["no account", 4],
  ["a refused account", 14],
] as const) {
  test(`a sign-in for ${before} that finishes after a restart is checked right then, and nothing from before counts`, async () => {
    // The sign-in is kept by the time of the clock, which goes on through a restart.
    vi.useFakeTimers({ now: 0, toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const made = stage();
    const { asked, run } = made;
    const state = await run(
      Effect.gen(function* starts() {
        yield* setUp;
        if (before === "no account") {
          return yield* begin();
        }
        yield* refusedTwice(made);
        return yield* begin(true);
      })
    );
    asked.length = 0;
    await run(
      Effect.gen(function* restarted() {
        yield* TestClock.adjust(`${minutes} minutes`);
        yield* callbackPageLive.handler({
          headers: {},
          query_params: { code: "example", state },
        });
        assert.deepEqual(yield* stands, NEW);
        assert.deepEqual(asked, []);
        yield* firstCheck;
        assert.deepEqual(asked, ["/v1/check?limit=1"]);
        assert.deepEqual(yield* stands, {
          ...NEW,
          at: at(minutes),
          proof: "proved",
        });
      })
    );
  });
}

test("the later of two sign-ins proves nothing by itself, and has the account checked, also one refused since the first", async () => {
  const made = stage();
  const { answers, asked, run } = made;
  await run(
    Effect.gen(function* two() {
      yield* setUp;
      const [one, other, third] = [
        yield* begin(),
        yield* begin(),
        yield* begin(),
      ];
      answers.checks = { status: 503 };
      yield* finish(one);
      yield* firstCheck;
      yield* finish(other);
      const { at: worked, proof } = yield* stands;
      assert.deepEqual([worked, proof], [undefined, "unreachable"]);
      yield* nextFirstCheck;
      // Refused twice before the third comes back.
      answers.checks = { status: 403 };
      const check = findAccount(signsIn.id, "main").pipe(
        Effect.flatMap(checkNow)
      );
      yield* check;
      yield* TestClock.adjust("5 minutes");
      yield* check;
      assert.equal((yield* stands).proof, "refused");
      answers.checks = undefined;
      asked.length = 0;
      yield* finish(third);
      yield* firstCheck;
      assert.deepEqual(asked, ["/v1/check?limit=1"]);
      assert.deepEqual(yield* stands, { ...NEW, at: at(5), proof: "proved" });
    })
  );
});

test("signing in again on an account shown as an error clears what was said of it, and it is checked right then", async () => {
  const made = stage();
  const { answers, asked, run } = made;
  await run(
    Effect.gen(function* again() {
      yield* setUp;
      yield* refusedTwice(made);
      yield* finish(yield* begin(true));
      assert.deepEqual(yield* stands, NEW);
      asked.length = 0;
      // Refused still: that is a first no of the new sign-in, not one more of the old.
      answers.checks = { status: 403 };
      yield* firstCheck;
      assert.deepEqual(asked, ["/v1/check?limit=1"]);
      const { at: worked, proof, trouble } = yield* stands;
      assert.deepEqual(
        [worked, proof, trouble],
        [undefined, "unreachable", undefined]
      );
    })
  );
});

test("an account renamed before its first check is checked all the same, once", async () => {
  const { asked, run } = stage();
  await run(
    Effect.gen(function* renamed() {
      yield* setUp;
      yield* finish(yield* begin());
      yield* renameAccountLive.handler({
        account: "main",
        service: signsIn.id,
        to: "work",
      });
      asked.length = 0;
      yield* firstCheck;
      assert.deepEqual(asked, ["/v1/check?limit=1"]);
      const work = yield* findAccount(signsIn.id, "work");
      assert.equal(work.account, "main");
      assert.equal(work.proved_at, at(0));
    })
  );
});

test("a rename loses nothing that was found out about an account, and asks its service nothing", async () => {
  const made = stage();
  const { asked, run } = made;
  await run(
    Effect.gen(function* keeps() {
      yield* setUp;
      yield* refusedTwice(made);
      const before = yield* row;
      asked.length = 0;
      yield* renameAccountLive.handler({
        account: "main",
        service: signsIn.id,
        to: "work",
      });
      const {
        display_name: shown,
        named: _named,
        title,
        ...after
      } = yield* row;
      const { display_name: _shown, named: _before, ...same } = before;
      assert.deepEqual(after, same);
      assert.deepEqual([shown, title], ["work", "work"]);
      assert.deepEqual(asked, []);
    })
  );
});

test("a service that is asked who signed in has answered with that: the account works from then on", async () => {
  const { answers, asked, run } = stage();
  const { check: _check, ...api } = signsIn.api;
  const asks: OAuthService = {
    ...signsIn,
    api,
    identity: { id: "sub", name: "email", path: "/v1/me" },
  };
  answers.idToken = false;
  answers.reply = { body: { email: "person@example.com", sub: "user-42" } };
  await run(
    Effect.gen(function* answered() {
      yield* setUp;
      yield* services.set(asks.id, asks);
      yield* TestClock.adjust("3 minutes");
      yield* finish(yield* begin(false, asks));
      assert.deepEqual(asked, ["/v1/me"]);
      const { proved_at: worked } = yield* findAccount(asks.id, "main");
      assert.equal(worked, at(3));
    })
  );
});
