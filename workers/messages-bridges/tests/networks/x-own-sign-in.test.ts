// X taken over from the person's own browser: the cookies wait in iii's secrets and go to the
// bridge instead of a new sign-in on X's page. Stand-ins and their sources are in ./x-browser.ts.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call, eventText } from "iii-effect";
import { test } from "vitest";

import { plain } from "../../../connect/src/steps-words.ts";
import { dropBrought } from "../../src/contracts.ts";
import { accountId } from "../../src/portals.ts";
import { keptAccount } from "../../src/shared.ts";
import {
  heldInMemory,
  letGoOfLeft,
  prune,
} from "../../src/sign-in-registry.ts";
import { keptLogins } from "../../src/sign-in-state.ts";
import { unconfirmedAt } from "../../src/sign-in-unconfirmed.ts";
import { dropStale } from "../../src/sign-in-waiting.ts";
import { ENDS, refusedWith } from "../../src/sign-in-words.ts";
import { foundLogins } from "../../src/sweep.ts";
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

const WHOSE = { whose: { name: "@example" } };
const ACCOUNT = accountId("twitter", LOGIN);
const LOGOUT = `/logout/${LOGIN}`;

/** Signs in with what waits, its PIN typed: the bridge then has the login. */
const signedIn = async (x: Awaited<ReturnType<typeof xBrowser>>) => {
  const asked = await x.advance(row);
  assert.ok("ask" in asked);
  return await x.advance({
    ...row,
    input: { pin: PIN },
    sign_in_id: asked.sign_in_id,
  });
};

/** Whether the account may be used here: what every read, write and event of this worker asks. */
const isUsable = async (x: Awaited<ReturnType<typeof xBrowser>>) => {
  const answer = await x.run(Effect.result(keptAccount(ACCOUNT)));
  const kept = await x.run(keptLogins);
  assert.equal(kept.has(`twitter/${LOGIN}`), answer._tag === "Success");
  return answer._tag === "Success";
};

test("a waiting sign-in goes to the bridge, and after the PIN nobody uses the account before the person's yes", async () => {
  const x = await xBrowser({ own });
  assert.deepEqual(await signedIn(x), WHOSE);
  assert.deepEqual(x.web.started, [], "no page of X's opens");
  assert.deepEqual(x.cookiesSent, [COOKIES]);
  assert.deepEqual(x.deleted, DELETED);
  assert.ok(x.connected(), "the bridge has it");
  assert.equal(await isUsable(x), false);
  assert.deepEqual(await x.answers(true), {
    done: { id: LOGIN, name: "@example" },
  });
  assert.equal(await isUsable(x), true);
  assert.deepEqual(await x.answers(false), { over: true });
  assert.ok(x.connected(), "a no after the yes ends nothing");
  assert.ok(!eventText(x.events).includes(COOKIE_MARKER));
  assert.ok(!JSON.stringify(x.stateCalls).includes(COOKIE_MARKER));
});

test("without a PIN the person is asked all the same", async () => {
  const x = await xBrowser({ afterCookies: "complete", own });
  assert.deepEqual(await x.advance(row), WHOSE);
  assert.equal(await isUsable(x), false);
});

test("a no signs it out at X, and only a no does", async () => {
  const x = await xBrowser({ own });
  assert.deepEqual(await signedIn(x), WHOSE);
  // Asked for again, as after a reload or a restart: the same question, and nothing new at X.
  assert.deepEqual(await x.advance(row), WHOSE);
  await x.run(prune(Date.now() + 3_600_000));
  await x.run(letGoOfLeft);
  const found = await x.run(foundLogins(heldInMemory));
  assert.equal(found.count, 0, "it is no found login either");
  assert.ok(!x.paths.includes(LOGOUT));
  assert.equal(await isUsable(x), false);
  assert.deepEqual(await x.answers(false), { over: true });
  assert.ok(x.paths.includes(LOGOUT));
  assert.equal(x.connected(), false);
  assert.deepEqual(await x.answers(true), { over: true }, "too late");
  assert.equal(await isUsable(x), false);
});

const asList = (cookies: Readonly<Record<string, string>>) =>
  Object.entries(cookies).map(([name, value]) => ({ name, value }));

test("an answer from a page that still shows an older question counts for nobody", async () => {
  const x = await xBrowser({ own });
  assert.deepEqual(await signedIn(x), WHOSE);
  const first = await x.run(unconfirmedAt(row));
  assert.ok(first);
  assert.deepEqual(await x.answers(false), { over: true });
  x.send(own);
  assert.deepEqual(await signedIn(x), WHOSE);
  const ended = x.paths.filter((path) => path === LOGOUT).length;
  assert.deepEqual(await x.answers(true, first.sign_in), { over: true });
  assert.equal(await isUsable(x), false, "its yes keeps no other");
  assert.deepEqual(await x.answers(false, first.sign_in), { over: true });
  assert.equal(
    x.paths.filter((path) => path === LOGOUT).length,
    ended,
    "its no signs no other out"
  );
  assert.ok("done" in (await x.answers(true)));
  assert.equal(await isUsable(x), true);
});

test("one the person left before it was used is forgotten by its mark, and a newer one stays", async () => {
  const x = await xBrowser();
  const first = await x.brings(asList(COOKIES));
  assert.ok("mark" in first && first.mark !== undefined);
  const drop = call(dropBrought, { mark: first.mark, service: row.service });
  const newer = { ...COOKIES, ct0: `${COOKIES.ct0}-newer` };
  assert.ok("brought" in (await x.brings(asList(newer))), "in its place");
  assert.deepEqual(await x.run(drop), { dropped: false });
  assert.deepEqual(x.deleted, []);
  const again = await x.brings(asList(COOKIES));
  assert.ok("mark" in again && again.mark !== undefined);
  assert.deepEqual(await x.run(drop), { dropped: false }, "the same cookies");
  assert.deepEqual(x.deleted, []);
  const last = call(dropBrought, { mark: again.mark, service: row.service });
  assert.deepEqual(await x.run(last), { dropped: true });
  assert.deepEqual(x.deleted, DELETED);
});

test("one brought while another waits for its yes is not left for the next sign-in", async () => {
  const x = await xBrowser({ own });
  assert.deepEqual(await signedIn(x), WHOSE);
  x.send(own);
  assert.deepEqual(await x.advance(row), WHOSE, "the open question again");
  assert.deepEqual(x.deleted, [...DELETED, ...DELETED]);
  assert.deepEqual(x.cookiesSent, [COOKIES], "it reached nobody");
});

test("what the page brings waits for the next sign-in, without what the bridge does not ask for", async () => {
  const x = await xBrowser();
  const cookies = asList(COOKIES);
  assert.deepEqual(await x.brings(cookies.slice(1)), {
    refused: { why: ENDS.ownIncomplete("X") },
  });
  assert.ok(
    "brought" in
      (await x.brings([...cookies, { name: "twid", value: "never kept" }]))
  );
  assert.deepEqual(await signedIn(x), WHOSE);
  assert.deepEqual(x.cookiesSent, [COOKIES]);
  assert.ok(!eventText(x.events).includes(COOKIE_MARKER));
});

test("a PIN prompt closed before it was answered takes the sign-in with it", async () => {
  const x = await xBrowser({ own });
  const first = await x.advance(row);
  assert.ok("ask" in first);
  await x.stop(first.sign_in_id);
  assert.deepEqual(x.deleted, DELETED);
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
  assert.deepEqual(done, WHOSE);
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
  test(`X signs in all the same when ${secretsFail} fails, and the sweep goes on`, async () => {
    const x = await xBrowser({ own, secretsFail });
    const asked = await x.advance(row);
    assert.ok("ask" in asked);
    const done = await x.advance({
      ...row,
      input: { pin: PIN },
      sign_in_id: asked.sign_in_id,
    });
    assert.deepEqual(done, WHOSE);
    await x.run(dropStale("twitter", Date.now() + 3_600_000));
    assert.deepEqual(x.deleted, []);
    const tried = x.secretCalls.filter((id) => id === secretsFail);
    assert.equal(tried.length, tries);
    assert.ok(!eventText(x.events).includes(COOKIE_MARKER));
  });
}

test("one nobody used is deleted after ten minutes, and not before", async () => {
  const x = await xBrowser({ own });
  const now = Date.now();
  await x.run(dropStale("twitter", now + 9 * 60_000));
  assert.deepEqual(x.deleted, []);
  await x.run(dropStale("twitter", now + 11 * 60_000));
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
    true,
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
    true,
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
    true,
  ],
  [
    "X wants checked on its own page first",
    { afterCookies: "account_access", own },
    refusedWith("X", 403),
    true,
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
    true,
  ],
  [
    "the bridge refuses this worker's secret for",
    { cookiesFailure: { errcode: "M_UNKNOWN_TOKEN", status: 401 }, own },
    ENDS.setup("X"),
    true,
  ],
  [
    "the bridge fails on",
    { cookiesFailure: { errcode: "M_UNKNOWN", status: 503 }, own },
    refusedWith("X", 503),
    true,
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
