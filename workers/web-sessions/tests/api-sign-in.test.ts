import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { stateGet } from "iii-effect/state";
import { test } from "vitest";
import { defineSite } from "web-sessions/site";
import { withWebSessions } from "web-sessions/testing";
import type { Answer, SiteRequest } from "web-sessions/testing";

import { check, listAccounts, signIn } from "../src/contracts.ts";
import { until } from "./harness.ts";

// Copies of the relevant declarations. Both services depend on web-sessions.
const schalter = "https://schalter.asvz.ch";
const provider = "https://idp.asvz.ch";
const member = "/tn-api/api/MemberPerson";
const asvz = defineSite({
  apis: [
    {
      auth: [
        {
          header: "authorization",
          origin: schalter,
          prefix: "Bearer ",
          storage: "access_token",
        },
      ],
      origin: schalter,
    },
    { origin: "https://www.asvz.ch" },
  ],
  endpoints: [{ method: "GET", path: member }],
  id: "asvz",
  name: "ASVZ",
  origins: [schalter, provider, "https://login.eduid.ch"],
  pages: ["/tn", "/tn/lessons/*"],
  signed_in: { endpoint: member },
  transport: "http",
});

const account = "sports";
const named = { account, site: asvz.site.id };
const profile = { memberNumber: 42 };
const readProfile = asvz.json({ account, method: "GET", path: member });

const token = "synthetic-member-session";
const memberApp = async (
  signedIn: boolean,
  answer: (request: SiteRequest) => Answer = () => ({ json: profile })
) => {
  let firstVisit = true;
  let presses = 0;
  return await withWebSessions(
    asvz,
    {
      "/": () => {
        // Only the sign-in tab gets the token. A later check has to restore it.
        if (firstVisit && signedIn) {
          firstVisit = false;
          return {
            headers: { "set-cookie": "session=original; Path=/" },
            html: `<script>localStorage.setItem("access_token", "${token}")</script>`,
          };
        }
        return "<main>ASVZ</main>";
      },
      [`${provider}/`]: "<main>Provider</main>",
      [`GET ${member}`]: (request) => {
        if (request.headers.authorization !== `Bearer ${token}`) {
          return { json: {}, status: 401 };
        }
        return answer(request);
      },
    },
    {
      accounts: [],
      // Pressed once. Asked again, the person gives up.
      person: async () => {
        presses += 1;
        return await Promise.resolve(presses === 1);
      },
    }
  );
};

const byHand = Effect.gen(function* finish() {
  const started = yield* call(signIn, named);
  const result = yield* until(
    "Continue to finish checking the member",
    call(listAccounts, { site: named.site }),
    ({ accounts }) =>
      accounts.some((a) => a.account === account && a.state !== "signing_in")
  );
  const current = result.accounts.find((a) => a.account === account);
  return { current, result, started };
});

const assertPrivate = async (
  h: Awaited<ReturnType<typeof memberApp>>,
  ...results: readonly unknown[]
) => {
  const record = await h.run(
    call(stateGet, {
      key: `${named.site}/${account}`,
      scope: "web-sessions.accounts",
    })
  );
  assert.ok(record._tag === "Success");
  assert.partialDeepStrictEqual(record.success, named);
  assert.ok(!JSON.stringify(record.success).includes(token));
  const requests = h.seen.map((request) => {
    if (request.path !== member || request.origin !== schalter) {
      return request;
    }
    const { authorization, ...headers } = request.headers;
    assert.equal(authorization, `Bearer ${token}`);
    return { ...request, headers };
  });
  assert.ok(h.events.some((e) => JSON.stringify(e).includes(signIn.id)));
  const visible = JSON.stringify({ events: h.events, requests, results });
  assert.ok(!visible.includes(token));
};

test("ASVZ Continue and later checks save each rotated cookie for the next member read", async ({
  onTestFinished,
}) => {
  const sessions = ["original", "rotated", "rotated", "renewed"];
  let calls = 0;
  const h = await memberApp(true, (request) => {
    const expected = sessions[calls];
    calls += 1;
    if (request.account !== expected) {
      return { json: {}, status: 401 };
    }
    if (calls === 1 || calls === 3) {
      const next = calls === 1 ? "rotated" : "renewed";
      return {
        headers: { "set-cookie": `session=${next}; Path=/` },
        json: {},
      };
    }
    return { json: profile };
  });
  onTestFinished(h.close);
  const finished = await h.run(byHand);
  assert.ok(finished._tag === "Success");
  assert.equal(finished.success.current?.state, "connected");
  const read = await h.run(readProfile);
  assert.ok(read._tag === "Success");
  assert.deepEqual(read.success.body, profile);
  const verified = await h.run(call(check, named));
  assert.ok(verified._tag === "Success");
  assert.equal(verified.success.state, "connected");
  const again = await h.run(readProfile);
  assert.ok(again._tag === "Success");
  assert.deepEqual(again.success.body, profile);
  assert.deepEqual(
    h.tabRequests
      .filter((url) => url.pathname === member)
      .map((url) => url.href),
    [`${schalter}${member}`, `${schalter}${member}`]
  );
  await assertPrivate(
    h,
    finished.success,
    read.success,
    verified.success,
    again.success
  );
  assert.deepEqual(
    h.seen.filter((r) => r.path === member).map((r) => r.account),
    sessions
  );
});

test("a refused member read keeps the credential out of failures and events", async ({
  onTestFinished,
}) => {
  let first = true;
  const h = await memberApp(true, () => {
    if (first) {
      first = false;
      return { json: profile };
    }
    return { json: { error: token }, status: 401 };
  });
  onTestFinished(h.close);
  const finished = await h.run(byHand);
  assert.ok(finished._tag === "Success");
  assert.equal(finished.success.current?.state, "connected");
  const read = await h.run(readProfile);
  assert.ok(read._tag === "Failure");
  assert.equal(read.failure._tag, "NeedsPerson");
  const listed = await h.run(call(listAccounts, { site: named.site }));
  assert.ok(listed._tag === "Success");
  await assertPrivate(
    h,
    finished.success,
    listed.success,
    read.failure,
    read.failure.message
  );
});

test("ASVZ without the member token keeps nothing, and a profile read reports signed_out", async ({
  onTestFinished,
}) => {
  const h = await memberApp(false);
  onTestFinished(h.close);
  const finished = await h.run(byHand);
  assert.ok(finished._tag === "Success");
  assert.equal(finished.success.current?.state, "needs_person");
  assert.equal(finished.success.current.why, "sign_in_incomplete");
  // Once for each time the wait ended: after Continue, and when the person gave up.
  const checks = h.seen.filter((r) => r.path === member).length;
  assert.equal(checks, 2);
  // Give the read a session without the token so it reaches the site independently.
  await h.connect(account);
  const read = await h.run(readProfile);
  assert.ok(read._tag === "Failure");
  assert.equal(read.failure._tag, "NeedsPerson");
  assert.equal(read.failure.why, "signed_out");
  assert.ok(h.seen.filter((r) => r.path === member).length > checks);
});

test("ASVZ never follows a profile redirect, even on the member origin", async ({
  onTestFinished,
}) => {
  const h = await memberApp(true, () => ({ redirect: "/tn" }));
  onTestFinished(h.close);
  const finished = await h.run(byHand);
  assert.ok(finished._tag === "Success");
  assert.equal(finished.success.current?.why, "not_confirmed");
  assert.ok(!h.seen.some((r) => r.path === "/tn"));
  await assertPrivate(h, finished.success);
});

for (const status of [429, 503]) {
  test(`ASVZ keeps the sign-in when its check is refused with ${status}`, async ({
    onTestFinished,
  }) => {
    const h = await memberApp(true, () => ({ json: { error: token }, status }));
    onTestFinished(h.close);
    const finished = await h.run(byHand);
    assert.ok(finished._tag === "Success");
    assert.equal(finished.success.current?.why, "not_confirmed");
    await assertPrivate(h, finished.success);
  });
}

test("a declared cookie-only check uses the tab even with the default HTTP transport", async ({
  onTestFinished,
}) => {
  const origin = "https://shop.example.com";
  const path = "/profile";
  const store = defineSite({
    endpoints: [{ method: "GET", path }],
    id: "shop",
    name: "Shop",
    origins: [origin],
    pages: ["/"],
    signed_in: { endpoint: path },
  });
  const h = await withWebSessions(store, {
    "/": "<main>Shop</main>",
    [path]: (r) => ({ json: {}, status: r.account === "personal" ? 200 : 401 }),
  });
  onTestFinished(h.close);
  const verify = call(check, { account: "personal", site: store.site.id });
  const result = await h.run(verify);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.state, "connected");
  assert.deepEqual(
    h.tabRequests.map((url) => url.href),
    [`${origin}/`, `${origin}${path}`]
  );
});

const shop = "https://www.migros.ch";
const cumulus = "/retentionapi/public/web/v1/cumulus-profile";
const visitor = "/authentication/public/v1/api/guest";
const migros = defineSite({
  apis: [
    {
      auth: [
        {
          header: "leshopch",
          token: { from_header: "leshopch", method: "GET", path: visitor },
        },
      ],
      origin: shop,
    },
  ],
  endpoints: [
    { method: "GET", path: visitor },
    { method: "GET", path: cumulus },
  ],
  id: "migros",
  name: "Migros",
  origins: [shop, "https://login.migros.ch", "https://account.migros.ch"],
  pages: ["/**"],
  signed_in: { endpoint: cumulus },
  transport: "page",
});

test("Migros still checks the Cumulus profile in the page with the account cookie", async ({
  onTestFinished,
}) => {
  const h = await withWebSessions(migros, {
    "/": "<main>Shop</main>",
    [cumulus]: (request) =>
      request.account === "personal"
        ? { json: profile }
        : { json: {}, status: 401 },
  });
  onTestFinished(h.close);
  const verify = call(check, { account: "personal", site: migros.site.id });
  const connected = await h.run(verify);
  assert.ok(connected._tag === "Success");
  assert.equal(connected.success.state, "connected");
  h.signOut("personal");
  const expired = await h.run(verify);
  assert.ok(expired._tag === "Success");
  assert.equal(expired.success.why, "signed_out");
  assert.deepEqual(
    h.tabRequests
      .filter((url) => url.pathname === cumulus)
      .map((url) => url.href),
    [`${shop}${cumulus}`, `${shop}${cumulus}`]
  );
});
