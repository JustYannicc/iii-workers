import assert from "node:assert/strict";

import {
  AccountNotFound as MissingAccount,
  UnknownService,
  webClaim,
} from "connect/contracts";
import { Deferred, Effect, Fiber, Layer } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { AccountNotFound, webSession } from "../src/connect-contracts.ts";
import { connectSessions } from "../src/connect-store.ts";
import { listAccounts, register, signIn, signOut } from "../src/contracts.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { fakeSecrets } from "../src/testing/secrets.ts";
import { asWorker, harness, until } from "./harness.ts";
import { describeStandIn } from "./stand-in/site.ts";

const account = { account: "personal", site: "stand-in" };
const site = describeStandIn("https://shop.example.com");
const signedIn = '<main data-user="personal">Account</main>';

test("the site owner sees the account while only managers see tab results", async () => {
  const browser = fakeBrowser({
    send: async () => await Promise.resolve(new Response(signedIn)),
  });
  browser.person = async () => await Promise.resolve(true);
  const h = harness({
    browser,
    caller: "shop",
    owners: { "stand-in": "shop" },
  });
  await Effect.runPromise(
    Effect.gen(function* visibility() {
      yield* call(register, site);
      const started = yield* asWorker(call(signIn, account));
      const listed = call(listAccounts, { include_active: true });
      const manager = yield* until(
        "the manager to see the result",
        asWorker(listed),
        (out) => out.accounts[0]?.sign_ins?.length === 1
      );
      const owner = yield* listed;
      assert.deepEqual(manager.accounts[0]?.sign_ins, [
        { id: started.sign_in_id, state: "connected" },
      ]);
      assert.equal(owner.accounts[0]?.state, "connected");
      assert.equal(owner.accounts[0]?.sign_ins, undefined);
      assert.equal(owner.accounts[0]?.active_sign_in, undefined);
      assert.equal(manager.accounts[0]?.active_sign_in, null);
      yield* asWorker(call(signOut, account));
      const next = yield* asWorker(call(signIn, account));
      const again = yield* until(
        "a new sign-in after forgetting the first",
        asWorker(listed),
        (out) => out.accounts[0]?.state === "connected"
      );
      assert.deepEqual(again.accounts[0]?.sign_ins, [
        { id: next.sign_in_id, state: "connected" },
      ]);
    }).pipe(Effect.provide(h.worker))
  );
});

test("an older timeout checked after a newer success leaves both outcomes intact", async () => {
  const checking = Promise.withResolvers<true>();
  const resume = Promise.withResolvers<true>();
  let first = true;
  const browser = fakeBrowser({
    send: async (url) => {
      if (first && url.pathname === "/account") {
        first = false;
        checking.resolve(true);
        await resume.promise;
        return new Response("Signed out");
      }
      return new Response(signedIn);
    },
  });
  browser.person = async () => await Promise.resolve(!first);
  const h = harness({ browser });
  const result = await h.run(
    Effect.gen(function* overlap() {
      yield* call(register, site);
      const retired = yield* call(signIn, account);
      yield* Effect.promise(async () => await checking.promise);
      const latest = yield* call(signIn, account);
      const before = yield* until(
        "the newer tab to connect",
        call(listAccounts, {}),
        (out) => out.accounts[0]?.state === "connected"
      );
      resume.resolve(true);
      yield* until(
        "both tabs to close",
        Effect.sync(() => browser.opened.open),
        (open) => open === 0
      );
      return { before, after: yield* call(listAccounts, {}), retired, latest };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { before, after, retired, latest } = result.success;
  assert.deepEqual(before.accounts[0]?.sign_ins, [
    {
      id: retired.sign_in_id,
      state: "needs_person",
      why: "sign_in_incomplete",
    },
    { id: latest.sign_in_id, state: "connected" },
  ]);
  assert.deepEqual(after, before);
});

for (const outcome of ["success", "failure"]) {
  test(`replacing a sign-in during verification discards the old tab's ${outcome}`, async () => {
    const checking = Promise.withResolvers<true>();
    const answer = Promise.withResolvers<Response>();
    const opening = Deferred.makeUnsafe<true>();
    const opened = Deferred.makeUnsafe<true>();
    const browser = fakeBrowser({
      beforeOpen: (number) =>
        number === 2
          ? Deferred.succeed(opening, true).pipe(
              Effect.andThen(Deferred.await(opened))
            )
          : Effect.void,
      send: async (url) => {
        if (url.pathname === "/account") {
          checking.resolve(true);
          const response = await answer.promise;
          return response.clone();
        }
        return new Response("Sign in");
      },
    });
    const second = Promise.withResolvers<boolean>();
    browser.person = async () =>
      browser.opened.count === 1 || (await second.promise);
    const h = harness({ browser });
    const result = await h.run(
      Effect.gen(function* replace() {
        yield* call(register, site);
        const first = yield* call(signIn, account);
        yield* Effect.promise(async () => await checking.promise);
        const next = yield* Effect.forkChild(call(signIn, account));
        // The new attempt owns the record, but its tab has not taken over Continue yet.
        yield* Deferred.await(opening);
        answer.resolve(
          new Response(outcome === "success" ? signedIn : "Sign in")
        );
        yield* until(
          "the first tab to close",
          Effect.sync(() => browser.opened.open),
          (count) => count === 0
        );
        const during = yield* call(listAccounts, {});
        const saved = h.kept.size;
        yield* Deferred.succeed(opened, true);
        yield* Fiber.join(next);
        second.resolve(false);
        yield* until(
          "the second tab to close",
          Effect.sync(() => browser.opened.open),
          (count) => count === 0
        );
        return { during, saved, first };
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success.during.accounts, [
      {
        ...account,
        state: "signing_in",
        sign_ins: [
          {
            id: result.success.first.sign_in_id,
            state: "needs_person",
            why: "sign_in_incomplete",
          },
        ],
      },
    ]);
    assert.equal(result.success.saved, 0);
  });
}

test("a first save refused with AccountNotFound tells the person to add the account in Connect", async () => {
  const missing = serve(
    implement(webClaim, () => Effect.succeed({})),
    implement(webSession, () =>
      Effect.fail(
        new AccountNotFound({
          account: account.account,
          available: [],
          service: account.site,
          sign_in_url: "https://connect.example.com",
        })
      )
    )
  ).pipe(
    Layer.provideMerge(
      testLayer({ name: "web-sessions", intercept: fakeSecrets(new Map()) })
    )
  );
  const browser = fakeBrowser({
    send: async () => await Promise.resolve(new Response(signedIn)),
  });
  browser.person = async () => await Promise.resolve(true);
  const h = harness({
    browser,
    sessions: connectSessions.pipe(Layer.provide(missing)),
  });
  const result = await h.run(
    Effect.gen(function* save() {
      yield* call(register, site);
      yield* call(signIn, account);
      return yield* until(
        "the first save to fail",
        call(listAccounts, {}),
        (out) => out.accounts[0]?.state === "needs_person"
      );
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const [row] = result.success.accounts;
  assert.equal(row?.why, "account_not_found");
  assert.match(row.fix ?? "", /add.*Connect/iu);
});

test("a direct start cannot borrow Connect's opening id and a refused claim opens no tab", async () => {
  const claims: (typeof webClaim.input.Type)[] = [];
  const refused = serve(
    implement(webClaim, (input) => {
      claims.push(input);
      if (input.opening_id !== undefined) {
        return Effect.fail(
          new MissingAccount({
            account: input.account,
            service: input.site,
            available: [],
            sign_in_url: "https://example.com/connect",
          })
        );
      }
      return Effect.fail(
        new UnknownService({ known: [], service: input.site })
      );
    })
  ).pipe(Layer.provideMerge(testLayer({ name: "web-sessions" })));
  const h = harness({
    caller: "connect",
    sessions: connectSessions.pipe(Layer.provide(refused)),
  });
  const result = await Effect.runPromise(
    Effect.gen(function* reserve() {
      yield* asWorker(call(register, site));
      const input = { ...account, opening_id: "first" };
      const direct = yield* Effect.flip(asWorker(call(signIn, input)));
      const page = yield* Effect.flip(call(signIn, input));
      return {
        direct,
        page,
        listed: yield* call(listAccounts, {}),
      };
    }).pipe(Effect.provide(h.worker))
  );
  assert.deepEqual(claims, [account, { ...account, opening_id: "first" }]);
  assert.equal(result.direct._tag, "SiteUnavailable");
  assert.match(result.direct.reason, /register.*Connect/u);
  assert.equal(result.page._tag, "SiteUnavailable");
  assert.match(result.page.reason, /add.*Connect/u);
  assert.deepEqual(result.listed.accounts, []);
  assert.equal(h.browser.opened.count, 0);
});
