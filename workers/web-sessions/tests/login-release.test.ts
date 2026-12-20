// A sign-in that gives a login back after its route refused it gives back only the references no
// other record names: a newer sign-in may hold the same username and password with a code added.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { register } from "../src/contracts.ts";
import { loginAllowed, releaseUnused } from "../src/logins.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness } from "./harness.ts";
import { describeStandIn } from "./stand-in/site.ts";

const site = describeStandIn("https://shop.example.com");
const account = "personal";
const login = { username: "secret://SHOP_USER", password: "secret://SHOP_PW" };
const withCode = { ...login, one_time_code: "secret://SHOP_CODE" };

test("only references no kept login names are given back", async () => {
  const h = harness({ browser: fakeBrowser({}) });
  const result = await h.run(
    Effect.gen(function* release() {
      yield* call(register, site);
      yield* loginAllowed(site, account, withCode, true);
      // The newer sign-in keeps all three: nothing goes back.
      yield* releaseUnused(site.id, account, login, [withCode]);
      const kept = yield* Effect.result(
        loginAllowed(site, account, withCode, false)
      );
      // Only the code was this attempt's own.
      yield* releaseUnused(site.id, account, withCode, [login]);
      const pair = yield* Effect.result(
        loginAllowed(site, account, login, false)
      );
      const code = yield* Effect.result(
        loginAllowed(site, account, withCode, false)
      );
      return { kept, pair, code };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.kept._tag, "Success");
  assert.equal(result.success.pair._tag, "Success");
  assert.ok(result.success.code._tag === "Failure");
  assert.match(
    JSON.stringify(result.success.code.failure),
    /one_time_code|code/u
  );
});
