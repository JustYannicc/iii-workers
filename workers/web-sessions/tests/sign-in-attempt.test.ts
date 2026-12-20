import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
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
