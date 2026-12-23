// Connected only ever follows a real call to the service that went through. Each step an account
// takes between them, from what the service answered: the first check after connecting, one that
// proves it, one nobody answered, one that refuses the account, one that refuses the sign-in, and
// how often a check that costs something is made.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { findAccount, services } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import { checkAll, checkFirst, checkNow, retryChecks } from "../src/check.ts";
import { checksFinished, isServiceAccount } from "../src/contracts.ts";
import type { Account, OAuthService, Service } from "../src/contracts.ts";
import { listAccountsLive, requestLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { checkCosts, proofOf, provedAt } from "../src/proof.ts";
import { whyNot } from "../src/services.ts";
import {
  CHECK,
  costly,
  paste,
  row,
  search,
  signIn,
  signsIn,
  stage,
} from "./proof-stage.ts";
import type { Reply } from "./proof-stage.ts";

const said = ({ proof, proved_at: at, status }: Account) => ({
  proof,
  proved: at !== undefined,
  status,
});

test("a sign-in that asked the service nothing is being checked, and proved only once the service answered", async () => {
  const { asked, run } = stage();
  await run(
    Effect.gen(function* first() {
      const record = yield* signIn();
      assert.deepEqual(asked, []);
      assert.deepEqual(said(yield* row), {
        proof: "checking",
        proved: false,
        status: "connected",
      });
      assert.equal(yield* checkFirst(record), true);
      assert.deepEqual(asked, ["/v1/check?limit=1"]);
      assert.deepEqual(said(yield* row), {
        proof: "proved",
        proved: true,
        status: "connected",
      });
      // Proved meanwhile: the same first check asks nothing again.
      assert.equal(yield* checkFirst(record), false);
      assert.equal(asked.length, 1);
    })
  );
});

test("an account whose first check was lost is checked by the next round, not a day later", async () => {
  const { asked, run } = stage();
  await run(
    Effect.gen(function* lost() {
      yield* signIn();
      assert.deepEqual((yield* retryChecks("timer")).checked, ["tasks:main"]);
      assert.equal(asked.length, 1);
      assert.equal((yield* row).proof, "proved");
      assert.deepEqual((yield* retryChecks("timer")).checked, []);
    })
  );
});

test.each<Reply>([
  { status: 503 },
  { status: 429 },
  { thrown: "silent" },
  { thrown: "offline" },
])(
  "a first check answered %j says unreachable, never proved, and is tried again within minutes",
  async (reply) => {
    const { answers, asked, run } = stage();
    await run(
      Effect.gen(function* missed() {
        const record = yield* signIn();
        answers.reply = reply;
        yield* checkFirst(record);
        assert.deepEqual(said(yield* row), {
          proof: "unreachable",
          proved: false,
          status: "connected",
        });
        yield* TestClock.adjust("59 seconds");
        assert.deepEqual((yield* retryChecks("timer")).unreachable, []);
        yield* TestClock.adjust("1 second");
        answers.reply = {};
        assert.deepEqual((yield* retryChecks("timer")).checked, ["tasks:main"]);
        assert.equal(asked.length, 2);
        assert.equal((yield* row).proof, "proved");
        assert.equal((yield* row).last_error, undefined);
      })
    );
  }
);

test("a service that stays away is asked after 1, 5 and 15 minutes, then every hour, and the last proof stands", async () => {
  const { answers, asked, run } = stage();
  await run(
    Effect.gen(function* away() {
      const record = yield* signIn();
      yield* checkFirst(record);
      const { proved_at: before } = yield* row;
      yield* TestClock.adjust("24 hours");
      answers.reply = { status: 503 };
      yield* checkAll(false);
      for (const [index, minutes] of [1, 5, 15, 60, 60].entries()) {
        yield* TestClock.adjust(`${minutes * 60 - 1} seconds`);
        yield* checkAll(false);
        assert.equal(asked.length, 2 + index, `not before ${minutes} minutes`);
        yield* TestClock.adjust("1 second");
        yield* checkAll(false);
        assert.equal(asked.length, 3 + index);
      }
      const after = yield* row;
      assert.deepEqual(said(after), {
        proof: "unreachable",
        proved: true,
        status: "connected",
      });
      assert.equal(after.proved_at, before);
    })
  );
});

test.each([
  [402, "unpaid", /^Tasks wants this account paid for/u],
  [403, "refused", /^Tasks knows this account but .*Sign in again/u],
] as const)(
  "a service that takes the sign-in and answers %s says %s, in one sentence, and keeps the sign-in",
  async (status, proof, sentence) => {
    const { answers, run } = stage();
    await run(
      Effect.gen(function* refused() {
        const record = yield* signIn();
        answers.reply = { status };
        yield* checkFirst(record);
        yield* TestClock.adjust("5 minutes");
        yield* retryChecks("timer");
        const after = yield* row;
        assert.deepEqual(said(after), {
          proof,
          proved: false,
          status: "connected",
        });
        assert.match(after.last_error ?? "", sentence);
      })
    );
  }
);

test("a service that refuses the sign-in itself needs a new one", async () => {
  const { answers, run } = stage();
  await run(
    Effect.gen(function* revoked() {
      const record = yield* signIn();
      answers.reply = { status: 401 };
      yield* checkFirst(record);
      const after = yield* row;
      assert.equal(after.status, "needs_sign_in");
      assert.equal(after.proof, undefined);
    })
  );
});

test("signing in again starts over: the proof of the sign-in before is not the new one's", async () => {
  const { run } = stage();
  await run(
    Effect.gen(function* again() {
      yield* checkFirst(yield* signIn());
      assert.equal((yield* row).proof, "proved");
      yield* signIn();
      assert.deepEqual(said(yield* row), {
        proof: "checking",
        proved: false,
        status: "connected",
      });
    })
  );
});

test("an account nothing can check says none, and no round calls it connected", async () => {
  const { asked, run } = stage();
  const { check: _check, ...api } = search.api;
  await run(
    Effect.gen(function* none() {
      yield* paste({ ...search, api });
      yield* checkAll(true);
      assert.deepEqual(asked, []);
      assert.deepEqual(said(yield* row), {
        proof: "none",
        proved: false,
        status: "connected",
      });
    })
  );
});

test("a pasted key is tried before it is kept: proved at once, or refused with nothing kept", async () => {
  const { answers, asked, run, world } = stage();
  await run(
    Effect.gen(function* pasted() {
      answers.reply = { status: 401 };
      const refused = yield* Effect.exit(paste(search));
      assert.ok(Exit.isFailure(refused));
      assert.deepEqual(world.records("connect.accounts"), []);
      assert.equal(world.secrets.size, 0);
      answers.reply = {};
      yield* paste(search);
      assert.equal(asked.length, 2);
      const kept = yield* row;
      assert.equal(kept.proof, "proved");
      assert.equal(kept.key_unchecked, undefined);
    })
  );
});

test("a key the service did not answer for is kept, and checked again as any new account", async () => {
  const { answers, run } = stage();
  await run(
    Effect.gen(function* unanswered() {
      answers.reply = { status: 503 };
      yield* paste(search);
      assert.equal((yield* row).proof, "checking");
      answers.reply = {};
      yield* retryChecks("timer");
      assert.equal((yield* row).proof, "proved");
    })
  );
});

test("a suite's check costs what its cheapest does: nothing where one is free or none is there", () => {
  const { check: _check, ...unchecked } = search.api;
  const none: Service = { ...search, api: unchecked };
  assert.equal(checkCosts([costly]), "a tenth of a US cent");
  assert.equal(checkCosts([none, costly]), "a tenth of a US cent");
  assert.equal(checkCosts([costly, search]), undefined);
  assert.equal(checkCosts([none]), undefined);
  assert.equal(checkCosts([]), undefined);
});

test("a check that costs something runs once as the key is given, and then only when the person asks", async () => {
  const { asked, run } = stage();
  await run(
    Effect.gen(function* once() {
      yield* paste(costly);
      assert.equal(asked.length, 1);
      for (const round of ["start", "timer", "store"] as const) {
        yield* TestClock.adjust("8 days");
        yield* checkAll(false);
        yield* checkAll(true);
        yield* retryChecks(round);
      }
      assert.equal(asked.length, 1, "no round asks, forced or not");
      assert.equal((yield* row).proof, "proved");
      const { account } = yield* row;
      const now = findAccount(costly.id, account).pipe(
        Effect.flatMap(checkNow)
      );
      yield* now;
      assert.equal(asked.length, 2);
      yield* TestClock.adjust("9 minutes");
      yield* now;
      assert.equal(asked.length, 2, "it was answered moments ago");
      yield* TestClock.adjust("1 minute");
      yield* now;
      assert.equal(asked.length, 3);
    })
  );
});

test.each<Reply>([{ status: 503 }, { status: 429 }, { thrown: "silent" }])(
  "a check that costs something and got no answer (%j) is made again at growing intervals, six calls in all and no more",
  async (reply) => {
    const { answers, asked, run } = stage();
    await run(
      Effect.gen(function* unanswered() {
        answers.reply = reply;
        yield* paste(costly);
        assert.equal(asked.length, 1);
        for (const [again, minutes] of [1, 5, 15, 60, 360].entries()) {
          assert.deepEqual(said(yield* row), {
            proof: "unreachable",
            proved: false,
            status: "connected",
          });
          assert.equal((yield* row).check_ended, undefined);
          yield* TestClock.adjust(`${minutes * 60 - 1} seconds`);
          // Starting again is no reason to pay sooner.
          yield* retryChecks("start");
          yield* checkAll(true);
          assert.equal(asked.length, 1 + again);
          yield* TestClock.adjust("1 second");
          yield* retryChecks("timer");
          assert.equal(asked.length, 2 + again);
        }
        assert.equal((yield* row).check_ended, true);
        yield* TestClock.adjust("8 days");
        yield* checkAll(true);
        yield* retryChecks("start");
        assert.equal(asked.length, 6);
        answers.reply = {};
        yield* checkNow(yield* findAccount(costly.id, (yield* row).account));
        assert.equal(asked.length, 7);
        const after = yield* row;
        assert.equal(after.proof, "proved");
        assert.equal(after.check_ended, undefined);
      })
    );
  }
);

test("an account from before with a recorded use costs nothing; one without gets the one call, whatever error it carries", async () => {
  const { asked, run, world } = stage();
  await run(
    Effect.gen(function* before() {
      yield* paste(costly);
      const { account } = yield* row;
      const from = (more: Partial<AccountRecord>) => {
        asked.length = 0;
        world.changeAccount(
          costly.id,
          account,
          ({
            key_worked_at: _worked,
            proved_at: _proved,
            used_at: _used,
            ...old
          }) => ({ ...old, ...more })
        );
      };
      const failed = {
        last_error: { args: { service: "Search" }, id: "check.key" },
      };
      from({ key_worked_at: new Date(0).toISOString() });
      yield* retryChecks("start");
      yield* TestClock.adjust("8 days");
      yield* checkAll(false);
      assert.equal(asked.length, 0);
      from(failed);
      yield* retryChecks("start");
      yield* checkAll(false);
      assert.equal(asked.length, 1);
      assert.equal((yield* row).proof, "proved");
    })
  );
});

/** The record as it was before anything showed that the account works. */
const unproved = ({
  key_worked_at: _worked,
  paid_checks: _paid,
  proved_at: _proved,
  used_at: _used,
  ...old
}: AccountRecord): AccountRecord => old;

test("an account that worked before is not said to be given up on, however its check goes", async () => {
  const { answers, run } = stage();
  await run(
    Effect.gen(function* missedOnce() {
      yield* paste(costly);
      const { account } = yield* row;
      yield* TestClock.adjust("1 hour");
      const replies: readonly Reply[] = [
        { status: 503 },
        { status: 404 },
        { thrown: "offline" },
      ];
      for (const reply of replies) {
        answers.reply = reply;
        yield* checkNow(yield* findAccount(costly.id, account));
        assert.equal((yield* row).proof, "unreachable");
        assert.equal((yield* row).check_ended, undefined);
      }
    })
  );
});

test("connect says it stopped as soon as no paid check follows: after an answer that shows nothing, and after an offline Check now", async () => {
  const { answers, asked, run, world } = stage();
  await run(
    Effect.gen(function* stopped() {
      yield* paste(costly);
      const { account } = yield* row;
      const check = findAccount(costly.id, account).pipe(
        Effect.flatMap(checkNow)
      );
      world.changeAccount(costly.id, account, unproved);
      answers.reply = { status: 404 };
      yield* check;
      assert.equal((yield* row).proof, "unreachable");
      assert.equal((yield* row).check_ended, true);
      // Nothing was sent, so nothing starts again: it would cost once more.
      answers.reply = { thrown: "offline" };
      yield* check;
      assert.equal((yield* row).check_ended, true);
      assert.equal((yield* row).check_pending, undefined);
      asked.length = 0;
      yield* TestClock.adjust("30 days");
      yield* retryChecks("timer");
      yield* checkAll(true);
      assert.deepEqual(asked, []);
    })
  );
});

test("an offline Check now makes no paid check follow sooner than it would have", async () => {
  const { answers, asked, run } = stage();
  await run(
    Effect.gen(function* notSooner() {
      answers.reply = { status: 503 };
      yield* paste(costly);
      const { account } = yield* row;
      for (const minutes of [1, 5, 15]) {
        yield* TestClock.adjust(`${minutes} minutes`);
        yield* retryChecks("timer");
      }
      answers.reply = { thrown: "offline" };
      yield* checkNow(yield* findAccount(costly.id, account));
      assert.equal((yield* row).check_ended, undefined);
      asked.length = 0;
      yield* TestClock.adjust("59 minutes");
      yield* retryChecks("timer");
      assert.deepEqual(asked, []);
      answers.reply = {};
      yield* TestClock.adjust("1 minute");
      yield* retryChecks("timer");
      assert.equal(asked.length, 1);
      assert.equal((yield* row).proof, "proved");
    })
  );
});

test("a check that costs something and is refused is not repeated by itself: a use, or the person, says more", async () => {
  const { answers, asked, run } = stage();
  const used: Service = {
    ...costly,
    api: { ...costly.api, key_check: { paths: ["/v1/search"] } },
  };
  await run(
    Effect.gen(function* refused() {
      yield* paste(used);
      const { account } = yield* row;
      yield* TestClock.adjust("1 hour");
      answers.reply = { status: 402 };
      yield* checkNow(yield* findAccount(used.id, account));
      assert.equal((yield* row).proof, "unpaid");
      assert.equal((yield* row).check_ended, true);
      asked.length = 0;
      yield* TestClock.adjust("30 days");
      yield* checkAll(true);
      yield* retryChecks("start");
      assert.deepEqual(asked, []);
      answers.reply = {};
      yield* requestLive.handler({
        method: "GET",
        path: "/v1/search",
        service: used.id,
      });
      assert.equal((yield* row).proof, "proved");
    })
  );
});

test("an API that answers a failure with 200 proves nothing until its own field says so", async () => {
  const { answers, run } = stage();
  const numbered: Service = {
    ...search,
    api: {
      ...search.api,
      check: { ...CHECK, accepted: { field: "status", values: ["0"] } },
    },
  };
  await run(
    Effect.gen(function* inBody() {
      answers.reply = { body: { status: 601 } };
      yield* paste(numbered);
      assert.equal((yield* row).proof, "checking");
      yield* retryChecks("timer");
      assert.equal((yield* row).proof, "unreachable");
      answers.reply = { body: { status: 0 } };
      const [kept] = (yield* listAccountsLive.handler({})).accounts;
      yield* checkNow(yield* findAccount(numbered.id, kept?.account ?? ""));
      assert.equal((yield* row).proof, "proved");
    })
  );
});

test("an account from before proofs were kept stands where its last check left it", async () => {
  const { run, world } = stage();
  const named: Service = {
    ...search,
    identity: { id: "id", path: "/v1/me" },
  };
  await run(
    Effect.gen(function* before() {
      yield* paste(search);
      const { account } = yield* row;
      world.changeAccount(
        search.id,
        account,
        ({ key_worked_at: _worked, proved_at: _proved, ...old }) => ({
          ...old,
          checked_at: "2026-12-20T08:00:00.000Z",
        })
      );
      // Asked who is signed in, as every check of such a service does: that was a real call.
      yield* services.set(named.id, named);
      assert.deepEqual(said(yield* row), {
        proof: "proved",
        proved: true,
        status: "connected",
      });
      // One that only had its stored key read never was.
      yield* services.set(search.id, search);
      assert.equal((yield* row).proof, "checking");
    })
  );
});

test("a client that gets its own tokens is checked by asking for a new one, never by the one still held", async () => {
  const { run, tokensAsked } = stage();
  const machine: Service = {
    ...search,
    api: { base_url: search.api.base_url },
    auth: {
      token_endpoint: "https://search.example.com/token",
      type: "client_credentials",
    },
  };
  await run(
    Effect.gen(function* byClient() {
      yield* services.set(machine.id, machine);
      yield* linkNewKeyLive.handler({
        key: "made-up-secret",
        service: machine.id,
        user: "made-up-client",
      });
      assert.equal(tokensAsked(), 1);
      assert.equal((yield* row).proof, "proved");
      yield* checkAll(true);
      assert.equal(tokensAsked(), 2);
      yield* TestClock.adjust("6 hours");
      yield* checkAll(false);
      assert.equal(tokensAsked(), 3);
    })
  );
});

test("a website's account is proved by the worker that opened it, at that worker's time, never by being read", () => {
  const site: Service = {
    ...search,
    auth: { site: "search", type: "web_session" },
  };
  const read = {
    checked_at: "2026-12-23T12:00:00.000Z",
    connected_at: "2026-12-20T12:00:00.000Z",
  };
  assert.equal(proofOf(read, site), "checking");
  const opened = { ...read, web_checked_at: "2026-12-23T09:00:00.000Z" };
  assert.equal(proofOf(opened, site), "proved");
  assert.equal(provedAt(opened, site), "2026-12-23T09:00:00.000Z");
});

const withCheck = (check: Service["api"]["check"] & object): Service => ({
  ...search,
  api: { ...search.api, check },
});

test("a description's check is held to a whole path of its own API", () => {
  assert.equal(whyNot(withCheck(CHECK)), undefined);
  assert.equal(
    whyNot(withCheck({ body: { q: "iii" }, method: "POST", path: "/s" })),
    undefined
  );
  for (const bad of [
    { path: "v1/check" },
    { path: "//other.example.com" },
    { path: "/v1/check?limit=1" },
    { path: "/v1/{id}" },
    { body: {}, path: "/v1/check" },
    { path: "/v1/check", status: 400 },
    {
      accepted: { field: "tag", values: ["FORBIDDEN"] },
      path: "/v1/check",
      status: 403,
    },
  ]) {
    assert.ok(whyNot(withCheck(bad)) !== undefined, JSON.stringify(bad));
  }
  assert.ok(
    whyNot({
      ...search,
      api: { ...search.api, check: CHECK, secret_answers: ["/v1"] },
    }) !== undefined
  );
});

test.each([{ "retry-after": "60" }, { "x-ratelimit-remaining": "0" }] as const)(
  "a 403 that only says enough for now (%j) is no refusal: the account stays connected and is asked again soon",
  async (headers) => {
    const { answers, run } = stage();
    await run(
      Effect.gen(function* limited() {
        const record = yield* signIn();
        yield* checkFirst(record);
        yield* TestClock.adjust("6 hours");
        answers.reply = { headers, status: 403 };
        yield* checkAll(false);
        assert.deepEqual(said(yield* row), {
          proof: "unreachable",
          proved: true,
          status: "connected",
        });
        answers.reply = {};
        yield* TestClock.adjust("1 minute");
        yield* retryChecks("timer");
        assert.equal((yield* row).proof, "proved");
      })
    );
  }
);

test("a request that works after a refused check says so at once, however recent the last proof", async () => {
  const { answers, run } = stage();
  const used: Service = {
    ...search,
    api: { ...search.api, key_check: { paths: ["/v1/search"] } },
  };
  await run(
    Effect.gen(function* usedAfter() {
      yield* paste(used);
      yield* TestClock.adjust("6 hours");
      answers.reply = { status: 403 };
      yield* checkAll(false);
      yield* TestClock.adjust("5 minutes");
      yield* retryChecks("timer");
      assert.equal((yield* row).proof, "refused");
      answers.reply = {};
      yield* requestLive.handler({
        method: "GET",
        path: "/v1/search",
        service: used.id,
      });
      assert.equal((yield* row).proof, "proved");
      assert.equal((yield* row).last_error, undefined);
    })
  );
});

test.each([402, 403])(
  "renewing the token does not take back a refusal of the account (%s)",
  async (status) => {
    const { answers, run, tokensAsked } = stage();
    answers.tokenLasts = 3600;
    await run(
      Effect.gen(function* renewed() {
        const record = yield* signIn();
        answers.reply = { status };
        yield* checkFirst(record);
        yield* TestClock.adjust("5 minutes");
        yield* retryChecks("timer");
        const before = yield* row;
        assert.equal(before.proof, status === 402 ? "unpaid" : "refused");
        const asked = tokensAsked();
        yield* TestClock.adjust("2 hours");
        yield* requestLive.handler({
          method: "GET",
          path: "/v1/other",
          service: signsIn.id,
        });
        assert.equal(tokensAsked(), asked + 1);
        const after = yield* row;
        assert.equal(after.proof, before.proof);
        assert.equal(after.last_error, before.last_error);
      })
    );
  }
);

test("a check that gets no new token leaves the one still held in use", async () => {
  const { answers, run, tokensAsked } = stage();
  const machine: Service = {
    ...search,
    api: { base_url: search.api.base_url },
    auth: {
      token_endpoint: "https://search.example.com/token",
      type: "client_credentials",
    },
  };
  await run(
    Effect.gen(function* heldOn() {
      yield* services.set(machine.id, machine);
      yield* linkNewKeyLive.handler({
        key: "made-up-secret",
        service: machine.id,
        user: "made-up-client",
      });
      const use = requestLive.handler({
        method: "GET",
        path: "/v1/thing",
        service: machine.id,
      });
      yield* use;
      answers.tokenStatus = 503;
      yield* checkAll(true);
      assert.equal((yield* row).proof, "unreachable");
      const asked = tokensAsked();
      assert.equal((yield* use).status, 200);
      assert.equal(tokensAsked(), asked);
    })
  );
});

test("an account connect may not send for is not tried again every minute", async () => {
  const { asked, run, world } = stage();
  await run(
    Effect.gen(function* blocked() {
      const record = yield* signIn();
      // Turned on for another address than the service has now: refused before anything is sent.
      world.changeAccount(signsIn.id, record.account, (stored) => ({
        ...stored,
        on: {},
      }));
      yield* retryChecks("timer");
      const first = yield* findAccount(signsIn.id, record.account);
      assert.equal(first.status, "connected");
      yield* TestClock.adjust("1 minute");
      const again = yield* retryChecks("timer");
      assert.deepEqual(again.needs_sign_in, []);
      assert.deepEqual(asked, []);
    })
  );
});

test("an answer that is not what its service documents is a check that did not work, never a broken account", async () => {
  const { answers, run } = stage();
  // As Zoho People's description has it.
  const documented: Service = {
    ...signsIn,
    api: {
      ...signsIn.api,
      check: {
        accepted: { field: "response.status", values: ["0"] },
        path: "/people/api/views",
      },
    },
  };
  await run(
    Effect.gen(function* undocumented() {
      const record = yield* signIn();
      yield* services.set(documented.id, documented);
      for (const body of [
        { response: { result: [] } },
        { response: { status: 1 } },
      ]) {
        answers.reply = { body };
        yield* checkNow(yield* findAccount(documented.id, record.account));
        const after = yield* row;
        assert.deepEqual(said(after), {
          proof: "unreachable",
          proved: false,
          status: "connected",
        });
        assert.equal(
          after.last_error,
          "Tasks answered, but not as expected. It is checked again later."
        );
      }
      answers.reply = { body: { response: { status: 0 } } };
      yield* checkNow(yield* findAccount(documented.id, record.account));
      assert.equal((yield* row).proof, "proved");
    })
  );
});

test.each(["start", "timer"] as const)(
  "an account nothing has proved is checked once after connect starts, before the others, whatever error it carries (%s)",
  async (wake) => {
    const { asked, run, world } = stage();
    const other: Service = {
      ...search,
      api: { ...search.api, check: { path: "/v1/other" } },
      id: `other-${wake}`,
    };
    const old: Service = { ...search, id: `old-${wake}` };
    const { check: _check, ...unchecked } = old.api;
    await run(
      Effect.gen(function* afterAnUpdate() {
        yield* paste(other);
        yield* paste({ ...old, api: unchecked });
        const { accounts } = yield* listAccountsLive.handler({});
        const nameOf = (id: string) =>
          accounts.find(({ service }) => service === id)?.account ?? "";
        world.changeAccount(old.id, nameOf(old.id), (record) => ({
          ...record,
          checked_at: new Date(0).toISOString(),
          last_error: { args: { service: "Search" }, id: "check.refused" },
        }));
        world.changeAccount(other.id, nameOf(other.id), (record) => ({
          ...record,
          check_retry: { attempts: 1, early: false, next: 0, store: false },
          proved_at: new Date(0).toISOString(),
        }));
        // Its worker has not said yet what a check of it is.
        asked.length = 0;
        yield* retryChecks(wake);
        assert.deepEqual(asked, ["/v1/other"]);
        yield* services.set(old.id, old);
        world.changeAccount(other.id, nameOf(other.id), (record) => ({
          ...record,
          check_retry: { attempts: 1, early: false, next: 0, store: false },
        }));
        yield* retryChecks(wake);
        assert.deepEqual(asked.slice(1), ["/v1/check?limit=1", "/v1/other"]);
        const checked = yield* findAccount(old.id, nameOf(old.id));
        assert.equal(checked.last_error, undefined);
        assert.ok(checked.proved_at !== undefined);
      })
    );
  }
);

test("an account whose check is refused after a start is not asked again every minute", async () => {
  const { answers, asked, run, world } = stage();
  const shut: Service = { ...search, id: "shut" };
  await run(
    Effect.gen(function* refusedAgain() {
      yield* paste(shut);
      const { account } = yield* row;
      world.changeAccount(
        shut.id,
        account,
        ({ key_worked_at: _worked, proved_at: _proved, ...old }) => ({
          ...old,
          last_error: { args: { service: "Search" }, id: "check.refused" },
        })
      );
      asked.length = 0;
      answers.reply = { status: 403 };
      yield* retryChecks("start");
      yield* retryChecks("timer");
      yield* retryChecks("timer");
      assert.equal(asked.length, 1);
    })
  );
});

test("a check that is refused on purpose proves the key by what the refusal says, and by nothing else", async () => {
  const { answers, run } = stage();
  const free: Service = {
    ...search,
    api: {
      ...search.api,
      check: {
        accepted: { field: "tag", values: ["INCOMPLETE"] },
        body: {},
        method: "POST",
        path: "/v1/check",
        status: 400,
      },
    },
  };
  await run(
    Effect.gen(function* onPurpose() {
      answers.reply = { body: { tag: "INCOMPLETE" }, status: 400 };
      yield* paste(free);
      const { account } = yield* row;
      assert.equal((yield* row).proof, "proved");
      for (const reply of [
        { body: { tag: "OTHER" }, status: 400 },
        { body: { tag: "INCOMPLETE" } },
        { status: 400 },
      ]) {
        answers.reply = reply;
        yield* checkNow(yield* findAccount(free.id, account));
        assert.deepEqual(said(yield* row), {
          proof: "unreachable",
          proved: true,
          status: "connected",
        });
      }
      answers.reply = { body: { tag: "BAD_KEY" }, status: 401 };
      yield* checkNow(yield* findAccount(free.id, account));
      assert.equal((yield* row).status, "needs_sign_in");
    })
  );
});

test("after an update the accounts nothing shows to work are checked first of 50, and an open page is told of them before the rest", async () => {
  const told: number[] = [];
  const { answers, asked, run, world } = stage(({ functionId }, proceed) => {
    if (functionId !== checksFinished.id) {
      return proceed;
    }
    told.push(asked.length);
    return Effect.succeed({});
  });
  // As the account's own service says who is signed in, an old check of it shows that it works.
  const named: Service = {
    api: { base_url: search.api.base_url },
    auth: search.auth,
    id: "named",
    identity: { id: "id", name: "email", path: "/v1/me" },
    name: "Named",
  };
  await run(
    Effect.gen(function* updated() {
      answers.reply = { body: { email: "person@example.com", id: "user-42" } };
      for (let index = 0; index < 50; index += 1) {
        const service = index < 46 ? named : search;
        yield* paste({ ...service, id: `service-${index}` });
      }
      // As the connect before kept them: no proof, and a check of long ago.
      const { accounts } = yield* listAccountsLive.handler({});
      for (const { account, service } of accounts.filter(isServiceAccount)) {
        world.changeAccount(
          service,
          account,
          ({
            key_worked_at: _worked,
            proved_at: _proved,
            used_at: _used,
            ...old
          }) => old
        );
      }
      yield* TestClock.adjust("7 hours");
      asked.length = 0;
      told.length = 0;
      const { checked } = yield* checkAll(false);
      assert.equal(checked.length, 50);
      assert.deepEqual(
        asked.slice(0, 4),
        Array.from({ length: 4 }, () => "/v1/check?limit=1")
      );
      assert.ok(asked.slice(4).every((path) => path === "/v1/me"));
      assert.deepEqual(told, [4]);
    })
  );
});

/** As Zoho People says how a request went, and its worker reads it: as bytes, so no id loses digits. */
const inBody: OAuthService = {
  ...signsIn,
  api: {
    ...signsIn.api,
    check: {
      ...CHECK,
      accepted: [
        { field: "response.status", values: ["0"] },
        { field: "status", values: ["success"] },
        { field: "entries" },
        { field: "*.TotalHours" },
      ],
    },
  },
};

test.each<{
  readonly name: string;
  readonly service: OAuthService;
  readonly works: Reply;
  readonly fails: Reply;
}>([
  {
    fails: { status: 404 },
    name: "a 404",
    service: signsIn,
    works: { body: { items: [] } },
  },
  {
    fails: { body: { response: { status: 1 } } },
    name: "an answer that says it failed",
    service: inBody,
    works: { body: { response: { status: 0 } } },
  },
  {
    fails: { body: { status: "failure" } },
    name: "an answer of its newer form that says it failed",
    service: inBody,
    works: { body: { data: [], status: "success" } },
  },
  {
    fails: { body: { entries: null, status: "Present" } },
    name: "an answer without the field only a success has",
    service: inBody,
    works: { body: { entries: [], status: "Absent" } },
  },
  {
    fails: { body: { error: { code: 7019 }, TotalHours: "08:00" } },
    name: "an answer without that field a level down",
    service: inBody,
    works: { body: { "2026-03-05": { TotalHours: "00:00" } } },
  },
])(
  "a sign-in whose check only ever gets $name is connected by the first real request that goes through, and an open page is told",
  async ({ fails, service, works }) => {
    let told = 0;
    const { answers, run } = stage(({ functionId }, proceed) => {
      if (functionId !== checksFinished.id) {
        return proceed;
      }
      told += 1;
      return Effect.succeed({});
    });
    await run(
      Effect.gen(function* inUse() {
        const record = yield* signIn(service);
        const use = requestLive.handler({
          answer: "base64",
          method: "GET",
          path: "/v1/thing",
          service: service.id,
        });
        answers.reply = fails;
        yield* checkFirst(record);
        yield* use;
        assert.equal((yield* row).proof, "unreachable");
        told = 0;
        answers.reply = works;
        yield* use;
        assert.equal((yield* row).proof, "proved");
        assert.equal((yield* row).last_error, undefined);
        assert.equal(told, 1);
        // In order, it says nothing new: neither written nor told again.
        yield* use;
        assert.equal(told, 1);
      })
    );
  }
);

test("a refused account whose worker takes answers as bytes is fine again with the first that went through", async () => {
  const { answers, run } = stage();
  await run(
    Effect.gen(function* asBytes() {
      yield* signIn(inBody);
      const check = findAccount(inBody.id, "main").pipe(
        Effect.flatMap(checkNow)
      );
      answers.reply = { body: { response: { status: 0 } } };
      yield* check;
      answers.reply = { status: 403 };
      yield* check;
      yield* TestClock.adjust("5 minutes");
      yield* check;
      assert.equal((yield* row).proof, "refused");
      const use = requestLive.handler({
        answer: "base64",
        method: "GET",
        path: "/v1/thing",
        service: inBody.id,
      });
      for (const body of [
        { status: "failure" },
        { response: { status: 1 } },
        {},
      ]) {
        answers.reply = { body };
        yield* use;
        assert.equal((yield* row).proof, "refused");
      }
      answers.reply = { body: { data: [], status: "success" } };
      yield* use;
      assert.equal((yield* row).proof, "proved");
    })
  );
});

test("a sign-in in use before its first check is connected by that use, and an open page is told", async () => {
  let told = 0;
  const { run } = stage(({ functionId }, proceed) => {
    if (functionId !== checksFinished.id) {
      return proceed;
    }
    told += 1;
    return Effect.succeed({});
  });
  await run(
    Effect.gen(function* usedFirst() {
      yield* signIn();
      assert.equal((yield* row).proof, "checking");
      yield* requestLive.handler({
        method: "GET",
        path: "/v1/thing",
        service: signsIn.id,
      });
      assert.equal((yield* row).proof, "proved");
      assert.equal(told, 1);
    })
  );
});

test("a key is not connected by a request outside the paths its service declares: a public address proves nothing", async () => {
  const { answers, run } = stage();
  const declared: Service = {
    ...search,
    api: { ...search.api, key_check: { paths: ["/v1/search"] } },
  };
  await run(
    Effect.gen(function* publicAddress() {
      answers.reply = { status: 404 };
      yield* paste(declared);
      yield* checkNow(yield* findAccount(declared.id, (yield* row).account));
      const use = (path: string) =>
        requestLive.handler({ method: "GET", path, service: declared.id });
      answers.reply = {};
      yield* use("/v1/public");
      assert.equal((yield* row).proof, "unreachable");
      yield* use("/v1/search");
      assert.equal((yield* row).proof, "proved");
    })
  );
});

test("a request that goes through while only a retry was waiting is told to an open page", async () => {
  let told = 0;
  const { answers, run, world } = stage(({ functionId }, proceed) => {
    if (functionId !== checksFinished.id) {
      return proceed;
    }
    told += 1;
    return Effect.succeed({});
  });
  const used: Service = {
    ...search,
    api: { ...search.api, key_check: { paths: ["/v1/search"] } },
  };
  await run(
    Effect.gen(function* waiting() {
      yield* paste(used);
      const { account } = yield* row;
      yield* TestClock.adjust("1 hour");
      answers.reply = { thrown: "offline" };
      yield* checkNow(yield* findAccount(used.id, account));
      const missed = yield* findAccount(used.id, account);
      assert.equal(missed.last_error, undefined);
      assert.ok(missed.check_retry !== undefined);
      assert.ok(missed.proved_at !== undefined);
      told = 0;
      answers.reply = {};
      yield* requestLive.handler({
        method: "GET",
        path: "/v1/search",
        service: used.id,
      });
      assert.equal((yield* row).proof, "proved");
      assert.equal(told, 1);
      assert.equal(world.events.length, 1, "nobody else is told");
    })
  );
});

test("with the clock set back a day after a first refusal, a check is made again and minutes later counts", async () => {
  const { answers, asked, run } = stage();
  await run(
    Effect.gen(function* setBack() {
      yield* paste(search);
      const { account } = yield* row;
      const check = Effect.gen(function* checks() {
        yield* checkNow(yield* findAccount(search.id, account));
        return (yield* row).proof;
      });
      yield* TestClock.adjust("26 hours");
      answers.reply = { status: 403 };
      assert.equal(yield* check, "unreachable");
      yield* TestClock.setTime(2 * 3_600_000);
      asked.length = 0;
      // By itself, though its second look was set for a time a day away.
      yield* retryChecks("timer");
      assert.equal(asked.length, 1);
      assert.equal((yield* row).proof, "unreachable");
      yield* TestClock.adjust("5 minutes");
      yield* retryChecks("timer");
      assert.equal(asked.length, 2);
      assert.equal((yield* row).proof, "refused");
    })
  );
});
