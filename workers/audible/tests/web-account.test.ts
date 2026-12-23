import assert from "node:assert/strict";

import { Effect } from "effect";
import { call, waitFor } from "iii-effect";
import { test } from "vitest";
import { listAccounts, signIn } from "web-sessions/contracts";
import { withWebSessions } from "web-sessions/testing";

import { creditSteps, onWebsite, website, WEBSITES } from "../src/web.ts";

test("website sign-in requires a return to Audible before the account can read credits", async () => {
  const provider = WEBSITES.us.amazon;
  const signedIn = '<a href="/audible/signoutRedirect">Sign out</a>';
  let presses = 0;
  let returned = false;
  const engine = await withWebSessions(
    website,
    {
      "/": "<p>Sign in</p>",
      "/account/overview": () =>
        returned ? signedIn : { redirect: `${provider}/ap/signin` },
      [`${provider}/ap/signin`]: signedIn,
      "/account/credits": `${signedIn}<span class="credits-balance">3 credits</span>`,
    },
    {
      accounts: [],
      // Still on Amazon's page they press once, and give up as iii says that nobody is in.
      person: async () => {
        presses += 1;
        return await Promise.resolve(returned || presses === 1);
      },
    }
  );
  const site = website.site.id;
  const account = "work";
  const asConnect = { worker: "connect" };
  const finish = async () => {
    const opened = await engine.run(call(signIn, { site, account }), asConnect);
    assert.ok(opened._tag === "Success");
    assert.equal(opened.success.state, "signing_in");
    const list = async () =>
      await engine.run(call(listAccounts, { site }), asConnect);
    await Effect.runPromise(
      waitFor(
        "the website sign-in to finish",
        Effect.promise(async () => {
          const out = await list();
          assert.ok(out._tag === "Success");
          return out.success.accounts.some(
            (one) => one.account === account && one.state !== "signing_in"
          );
        })
      )
    );
    const out = await list();
    assert.ok(out._tag === "Success");
    return out.success.accounts.find((one) => one.account === account);
  };
  const read = async () =>
    await engine.run(
      website.run({
        account,
        intent: "read",
        steps: creditSteps,
        ...onWebsite("us"),
      })
    );
  try {
    const blocked = await finish();
    assert.equal(blocked?.state, "needs_person");
    assert.equal(presses, 2);
    assert.ok(engine.seen.some((request) => request.origin === provider));
    const failed = await read();
    assert.ok(failed._tag === "Failure");
    assert.equal(failed.failure._tag, "NeedsPerson");
    assert.ok(
      !engine.seen.some((request) => request.path === "/account/credits")
    );
    returned = true;
    const connected = await finish();
    assert.equal(connected?.state, "connected");
    const credits = await read();
    assert.ok(credits._tag === "Success");
    assert.deepEqual(credits.success.results.credits, { balance: "3 credits" });
  } finally {
    await engine.close();
  }
});
