import assert from "node:assert/strict";

import { Deferred, Effect, Fiber, Layer } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { AccountNotFound, webSession } from "../src/connect-contracts.ts";
import { connectSessions } from "../src/connect-store.ts";
import { listAccounts, register, signIn } from "../src/contracts.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { fakeSecrets } from "../src/testing/secrets.ts";
import { harness, until } from "./harness.ts";
import { describeStandIn } from "./stand-in/site.ts";

const account = { account: "personal", site: "stand-in" };
const site = describeStandIn("https://shop.example.com");
const signedIn = '<main data-user="personal">Account</main>';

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
