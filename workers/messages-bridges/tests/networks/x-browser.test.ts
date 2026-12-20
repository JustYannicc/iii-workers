import assert from "node:assert/strict";

import { eventText } from "iii-effect";
import { test } from "vitest";

import {
  COOKIES,
  enterCookies,
  LOGIN,
  PIN,
  PREFIX,
  row,
  SECRET,
  USER,
  xBrowser,
} from "./x-browser.ts";

const STEP = `/login/step/attempt/${PREFIX}enter_cookies/cookies`;

test("X's cookies step opens X's own sign-in page in iii's browser, handing over only the named cookies to the bridge's own submit", async () => {
  const { advance, bridgeUrl, paths, web } = await xBrowser();
  const first = await advance(row);
  assert.ok("browser" in first);
  assert.deepEqual(first.browser, { tab: "tab-1" });
  assert.deepEqual(web.started, [
    {
      auth: "secret://BRIDGE",
      fields: [
        { from: "cookie", key: "ct0", name: "ct0" },
        { from: "cookie", key: "auth_token", name: "auth_token" },
      ],
      sign_in: {
        done: "https://x.com/home",
        url: "https://x.com/i/flow/login",
      },
      site: "messages-bridges-twitter",
      to: {
        origin: bridgeUrl,
        path: `/_matrix/provision/v3${STEP}`,
        query: { txn_id: enterCookies.txn_id, user_id: USER },
      },
    },
  ]);
  assert.deepEqual(paths, ["/login/flows", "/login/start/cookies"]);
});

test("while the person signs in on X, the step answers the same tab again", async () => {
  const { advance, web } = await xBrowser();
  const first = await advance(row);
  assert.ok("browser" in first);
  const again = await advance({ ...row, sign_in_id: first.sign_in_id });
  assert.deepEqual(again, first);
  assert.deepEqual(web.statusRead, ["hand-over-1"]);
});

test("once the cookies reached the bridge, X's PIN is asked, and the PIN finishes the sign-in", async () => {
  const { advance, cookiesSent, events, paths, web } = await xBrowser();
  const first = await advance(row);
  assert.ok("browser" in first);
  const sign = { ...row, sign_in_id: first.sign_in_id };
  await web.submit();
  assert.deepEqual(cookiesSent, [COOKIES]);
  const asked = await advance(sign);
  assert.deepEqual(asked, {
    ask: [{ kind: "password", label: "4-digit X Chat PIN", name: "pin" }],
    sign_in_id: first.sign_in_id,
  });
  assert.deepEqual(await advance({ ...sign, input: { pin: PIN } }), {
    done: { id: LOGIN, name: "example" },
  });
  // The cookies went once; the step after them was read again by the cookies step's txn_id.
  assert.deepEqual(cookiesSent, [COOKIES]);
  assert.deepEqual(paths, [
    "/login/flows",
    "/login/start/cookies",
    STEP,
    STEP,
    `/login/step/attempt/${PREFIX}juicebox_pin/user_input`,
    "/whoami",
  ]);
  const logged = eventText(events);
  for (const kept of [SECRET, COOKIES.ct0, COOKIES.auth_token]) {
    assert.ok(!logged.includes(kept));
  }
  assert.ok(!logged.split(/[^a-zA-Z0-9]+/u).includes(PIN));
});

for (const [state, why] of [
  ["refused", /X did not take the sign-in from the browser \(M_FORBIDDEN\)/u],
  ["expired", /ran out of time/u],
  ["cancelled", /was stopped/u],
] as const) {
  test(`a browser sign-in that ${state === "refused" ? "the bridge refused" : `was ${state}`} ends, and the login stops at the bridge`, async () => {
    const { advance, paths, web } = await xBrowser();
    const first = await advance(row);
    assert.ok("browser" in first);
    web.settle(
      state === "refused"
        ? { errcode: "M_FORBIDDEN", id: "hand-over-1", state, status: 403 }
        : { id: "hand-over-1", state }
    );
    const ended = await advance({ ...row, sign_in_id: first.sign_in_id });
    assert.ok("refused" in ended);
    assert.match(ended.refused.why, why);
    assert.equal(paths.at(-1), "/login/cancel/attempt");
    assert.ok(
      "refused" in (await advance({ ...row, sign_in_id: first.sign_in_id }))
    );
  });
}

test("cancelling a browser sign-in cancels its hand-over and stops the login at the bridge", async () => {
  const { advance, paths, stop, web } = await xBrowser();
  const first = await advance(row);
  assert.ok("browser" in first);
  assert.deepEqual(await stop(first.sign_in_id), { cancelled: true });
  assert.deepEqual(web.cancelled, ["hand-over-1"]);
  assert.deepEqual(paths, [
    "/login/flows",
    "/login/start/cookies",
    "/login/cancel/attempt",
  ]);
});

test("a login the hand-over finished at the bridge is ended by its id when the sign-in is cancelled", async () => {
  const { advance, paths, stop, web } = await xBrowser();
  const first = await advance(row);
  assert.ok("browser" in first);
  // As the contract lets web-sessions answer a submit the bridge completed.
  web.settle({
    id: "hand-over-1",
    next: {
      step_id: `${PREFIX}complete`,
      type: "complete",
      user_login_id: LOGIN,
    },
    state: "submitted",
    status: 200,
  });
  assert.deepEqual(await stop(first.sign_in_id), { cancelled: true });
  assert.deepEqual(web.cancelled, ["hand-over-1"]);
  assert.ok(paths.includes(`/logout/${LOGIN}`));
});

test("a cookies step needing a value from somewhere other than a cookie ends in plain words, naming it, before any tab opens", async () => {
  // castle_token as mautrix-twitter asks it (login.go L179-L195): from local storage or its app's own handling.
  const { advance, paths, web } = await xBrowser({
    ...enterCookies,
    cookies: {
      ...enterCookies.cookies,
      fields: [
        ...enterCookies.cookies.fields,
        {
          id: "castle_token",
          required: true,
          sources: [
            { name: "fi.mau.twitter.castle_token", type: "special" },
            { name: "fi.mau.twitter.castle_token", type: "local_storage" },
          ],
        },
      ],
    },
  });
  const ended = await advance(row);
  assert.ok("refused" in ended);
  assert.match(
    ended.refused.why,
    /^X needs something from the browser this sign-in cannot take yet \(castle_token\); start again later\.$/u
  );
  // Connect shows a refusal as written only in plain words: no bridge, matrix or worker words.
  assert.doesNotMatch(ended.refused.why, /bridge|matrix|worker|web-sessions/iu);
  assert.deepEqual(web.started, []);
  assert.deepEqual(paths, [
    "/login/flows",
    "/login/start/cookies",
    "/login/cancel/attempt",
  ]);
});

test("a cookies step that runs a script on its page ends in plain words before any tab opens", async () => {
  // mautrix-twitter's castle-token step (login.go L529-L537).
  const { advance, web } = await xBrowser({
    ...enterCookies,
    cookies: {
      extract_js: "(async () => ({}))()",
      fields: [],
      url: "https://x.com/robots.txt",
      wait_for_url_pattern: String.raw`^https://x\.com/robots\.txt$`,
    },
    step_id: `${PREFIX}castle_token`,
  });
  const ended = await advance(row);
  assert.ok("refused" in ended);
  assert.match(ended.refused.why, /a script run on its sign-in page/u);
  assert.deepEqual(web.started, []);
});
