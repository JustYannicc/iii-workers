// X taken over from the person's own browser: the cookies wait in iii's secrets and go to the
// bridge instead of a new sign-in on X's page. Stand-ins and their sources are in ./x-browser.ts.
import assert from "node:assert/strict";

import { eventText } from "iii-effect";
import { test } from "vitest";

import { plain } from "../../../connect/src/steps-words.ts";
import { dropStale } from "../../src/sign-in-waiting.ts";
import { ENDS, refusedWith } from "../../src/sign-in-words.ts";
import {
  COOKIE_MARKER,
  COOKIES,
  enterCookies2612,
  LOGIN,
  OWN,
  PIN,
  PREFIX,
  row,
  xBrowser,
} from "./x-browser.ts";
import type { XBrowser } from "./x-browser.ts";

const STEP = `/login/step/attempt/${PREFIX}enter_cookies/cookies`;
const DELETED = [JSON.stringify({ name: OWN })];
const own = JSON.stringify(COOKIES);

test("a waiting sign-in goes to the bridge, no page of X's opens, and the PIN finishes it", async () => {
  const x = await xBrowser({ own });
  const asked = await x.advance(row);
  assert.ok("ask" in asked);
  assert.deepEqual(asked.ask, [
    { kind: "password", label: "4-digit X Chat PIN", name: "pin" },
  ]);
  assert.deepEqual(x.web.started, []);
  assert.deepEqual(x.cookiesSent, [COOKIES]);
  // It stays until the sign-in is done.
  assert.deepEqual(x.deleted, []);
  assert.deepEqual(
    await x.advance({
      ...row,
      input: { pin: PIN },
      sign_in_id: asked.sign_in_id,
    }),
    { done: { id: LOGIN, name: "@example" } }
  );
  assert.deepEqual(x.deleted, DELETED);
  assert.ok(!eventText(x.events).includes(COOKIE_MARKER));
  assert.ok(!JSON.stringify(x.stateCalls).includes(COOKIE_MARKER));
});

test("a PIN prompt closed before it was answered costs nothing: the next start uses the same sign-in", async () => {
  const x = await xBrowser({ own });
  const first = await x.advance(row);
  assert.ok("ask" in first);
  await x.stop(first.sign_in_id);
  assert.deepEqual(x.deleted, []);
  assert.ok("ask" in (await x.advance(row)));
  assert.deepEqual(x.cookiesSent, [COOKIES, COOKIES]);
  assert.deepEqual(x.web.started, []);
});

test("a sign-in sent again while an older one finishes is not deleted with it", async () => {
  const x = await xBrowser({ own });
  const asked = await x.advance(row);
  assert.ok("ask" in asked);
  x.send(JSON.stringify({ ...COOKIES, ct0: "a newer one" }));
  const done = await x.advance({
    ...row,
    input: { pin: PIN },
    sign_in_id: asked.sign_in_id,
  });
  assert.ok("done" in done);
  assert.deepEqual(x.deleted, []);
});

test("one sent while a tab is open is not used up by X's check after that tab", async () => {
  const x = await xBrowser({ afterCookies: "account_access" });
  const opened = await x.advance(row);
  assert.ok("browser" in opened);
  x.send(own);
  await x.web.submit();
  const ended = await x.advance({ ...row, sign_in_id: opened.sign_in_id });
  assert.ok("refused" in ended);
  assert.deepEqual(x.cookiesSent, [COOKIES]);
  assert.deepEqual(x.deleted, []);
});

test("a tab is not opened for a step that says it needs its script", async () => {
  const x = await xBrowser({
    first: {
      ...enterCookies2612,
      cookies: { ...enterCookies2612.cookies, js_required: true },
    },
  });
  assert.deepEqual(await x.advance(row), {
    refused: { why: ENDS.asksScript("X") },
  });
  assert.deepEqual(x.web.started, []);
});

// Looked at as the sign-in is read, once it is done, and in the sweep; deleted in the last two.
for (const [secretsFail, tries] of [
  ["secrets::get", 3],
  ["secrets::delete", 2],
] as const) {
  test(`X is connected all the same when ${secretsFail} fails, and the sweep goes on`, async () => {
    const x = await xBrowser({ own, secretsFail });
    const asked = await x.advance(row);
    assert.ok("ask" in asked);
    const done = await x.advance({
      ...row,
      input: { pin: PIN },
      sign_in_id: asked.sign_in_id,
    });
    assert.ok("done" in done);
    await x.run(dropStale("twitter", 24, Date.now() + 25 * 3_600_000));
    assert.deepEqual(x.deleted, []);
    const tried = x.secretCalls.filter((id) => id === secretsFail);
    assert.equal(tried.length, tries);
    assert.ok(!eventText(x.events).includes(COOKIE_MARKER));
  });
}

test("the sweep deletes one nobody used within its hours, and only then", async () => {
  const x = await xBrowser({ own });
  const now = Date.now();
  await x.run(dropStale("twitter", 24, now));
  assert.deepEqual(x.deleted, []);
  await x.run(dropStale("twitter", 24, now + 25 * 3_600_000));
  assert.deepEqual(x.deleted, DELETED);
});

test("only the cookies the bridge names are sent on", async () => {
  const x = await xBrowser({
    own: JSON.stringify({ ...COOKIES, twid: "never sent" }),
  });
  assert.ok("ask" in (await x.advance(row)));
  assert.deepEqual(x.cookiesSent, [COOKIES]);
});

/** Each way a waiting sign-in ends: what the person reads, and whether it is used up. */
const ends: readonly (readonly [string, XBrowser, string, boolean])[] = [
  [
    "X no longer takes",
    { afterCookies: "bad_cookies", own },
    ENDS.ownRefused("X"),
    true,
  ],
  [
    "X answers with its sign-in page again",
    { afterCookies: "cookies_again", own },
    ENDS.ownRefused("X"),
    true,
  ],
  [
    "without one of the cookies",
    { own: JSON.stringify({ ct0: COOKIES.ct0 }) },
    ENDS.ownIncomplete("X"),
    true,
  ],
  ["that is no JSON", { own: "auth_token" }, ENDS.ownIncomplete("X"), true],
  [
    // v0.2612.0 answers it with 400 (login.go, ErrLoginRateLimited).
    "X holds back for now",
    {
      cookiesFailure: {
        errcode: "FI.MAU.TWITTER.RATE_LIMITED",
        status: 400,
      },
      own,
    },
    refusedWith("X", 429),
    false,
  ],
  [
    // v0.2609.0 answers it with 429.
    "X holds back for now, as the pinned bridge says it,",
    {
      cookiesFailure: {
        errcode: "FI.MAU.TWITTER.RATE_LIMITED",
        status: 429,
      },
      own,
    },
    refusedWith("X", 429),
    false,
  ],
  [
    // v0.2612.0 (login.go, ErrLoginBlocked): X's security check, not a locked account.
    "X stops with a security check",
    {
      cookiesFailure: {
        errcode: "FI.MAU.TWITTER.LOGIN_BLOCKED",
        status: 403,
      },
      own,
    },
    refusedWith("X", 429),
    false,
  ],
  [
    "X wants checked on its own page first",
    { afterCookies: "account_access", own },
    refusedWith("X", 403),
    false,
  ],
  [
    "of a suspended account",
    {
      cookiesFailure: {
        errcode: "FI.MAU.TWITTER.ACCOUNT_SUSPENDED",
        status: 403,
      },
      own,
    },
    refusedWith("X", 403),
    true,
  ],
  [
    "this worker may not read",
    { own: { code: "SECRET_FORBIDDEN" } },
    ENDS.setup("X"),
    false,
  ],
  [
    "of a locked account",
    {
      cookiesFailure: {
        errcode: "FI.MAU.TWITTER.ACCOUNT_LOCKED",
        status: 403,
      },
      own,
    },
    refusedWith("X", 403),
    false,
  ],
  [
    "the bridge refuses this worker's secret for",
    { cookiesFailure: { errcode: "M_UNKNOWN_TOKEN", status: 401 }, own },
    ENDS.setup("X"),
    false,
  ],
  [
    "the bridge fails on",
    { cookiesFailure: { errcode: "M_UNKNOWN", status: 503 }, own },
    refusedWith("X", 503),
    false,
  ],
  [
    "that cannot be read",
    { own: { code: "SECRET_BACKEND_UNAVAILABLE" } },
    ENDS.ownUnread("X"),
    false,
  ],
];

for (const [what, options, why, usedUp] of ends) {
  test(`a waiting sign-in ${what} ends in plain words and never opens X's sign-in page`, async () => {
    const x = await xBrowser(options);
    assert.deepEqual(await x.advance(row), { refused: { why } });
    assert.ok(
      plain(why, {
        id: row.service,
        kept: "on_machine",
        name: "X",
        worker: "messages-bridges",
      })
    );
    assert.deepEqual(x.web.started, []);
    assert.deepEqual(x.deleted, usedUp ? DELETED : []);
    assert.ok(!eventText(x.events).includes(COOKIE_MARKER));
  });
}

test("with v0.2612.0's steps X signs in both ways: its page's script is not needed, and its PIN is asked", async () => {
  const inTab = await xBrowser({
    afterCookies: "pin_2612",
    first: enterCookies2612,
  });
  const opened = await inTab.advance(row);
  assert.ok("browser" in opened);
  await inTab.web.submit();
  assert.ok(
    "ask" in (await inTab.advance({ ...row, sign_in_id: opened.sign_in_id }))
  );
  const taken = await xBrowser({
    afterCookies: "pin_2612",
    first: enterCookies2612,
    own,
  });
  assert.ok("ask" in (await taken.advance(row)));
  assert.ok(taken.paths.includes(STEP));
});
