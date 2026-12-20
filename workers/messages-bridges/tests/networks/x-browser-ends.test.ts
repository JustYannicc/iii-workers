// How X's browser sign-in ends, and what the person reads when it does: every sentence a sign-in
// can end with passes connect's own check of what a row may show (plain(), no address, no worker or
// bridge words) and holds no machine code; each way a hand-over ends at web-sessions is told as what
// happened; and a worker that restarts lets go of the hand-overs it left. The stand-ins are those of
// ./x-browser.ts, where each shape's source is named.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

import { eventText } from "iii-effect";
import { test, vi } from "vitest";

import { plain } from "../../../connect/src/steps-words.ts";
import { twitter } from "../../src/networks/twitter.ts";
import {
  CANNOT_START,
  ENDS,
  refusedWith,
  STATUSES_SAID,
} from "../../src/sign-in-words.ts";
import * as running from "../../src/sign-in.ts";
import { enterCookies, LOGIN, PREFIX, row, xBrowser } from "./x-browser.ts";

/** Rows as connect keeps them, for connect's own check of what a row shows. */
const ROWS = [
  {
    id: row.service,
    kept: "on_machine",
    name: "X",
    worker: "messages-bridges",
  },
  {
    id: "messages-bridges-whatsapp",
    kept: "on_machine",
    name: "WhatsApp",
    worker: "messages-bridges",
  },
] as const;

/**
 * A machine code in front of the person: an HTTP status, an error code (M_FORBIDDEN,
 * FI.MAU.TWITTER.BAD_COOKIES), or an id in snake case (castle_token, user_login_id).
 */
const MACHINE_CODE =
  /\b[1-5]\d\d\b|\b[A-Z][A-Z0-9]*(?:[_.][A-Z0-9]+)+\b|\b[a-z]+(?:_[a-z0-9]+)+\b/u;

const shownAsItIs = (words: string, label = "X") => {
  const rowOf = ROWS.find((each) => each.name === label) ?? ROWS[0];
  assert.ok(plain(words, rowOf), `not plain: ${words}`);
  assert.doesNotMatch(words, MACHINE_CODE, words);
};

test("every sentence a sign-in ends with, or a row says before a press, is plain and holds no machine code", () => {
  for (const { name } of ROWS) {
    for (const words of Object.values(ENDS)) {
      shownAsItIs(words(name), name);
    }
    for (const words of Object.values(CANNOT_START)) {
      shownAsItIs(words(name), name);
    }
    for (const status of [...STATUSES_SAID, 400, 404, 426, 500, undefined]) {
      shownAsItIs(refusedWith(name, status), name);
    }
  }
  // X's own refusals of a PIN step (src/networks/twitter.ts).
  for (const field of [
    { id: "pin", name: "Create your PIN code", type: "2fa_code" },
    { id: "something_else", type: "text" },
  ]) {
    const why = twitter.refuseField?.(field);
    assert.ok(why !== undefined);
    shownAsItIs(why);
  }
});

/** A string or template handed straight to an end, rather than through sign-in-words.ts. */
const LITERAL_END =
  /\b(?:end|refused)\(\s*(?:id,\s*sign,\s*)?["'`]|\bend:\s*["'`]|\bNOT_KEPT\b[^=]*=\s*\{[^}]*["'`]/u;

test("no sign-in end is written anywhere but sign-in-words.ts, so the test above reads every one", () => {
  const sources = readdirSync("src", { recursive: true, withFileTypes: true })
    .filter((each) => each.isFile() && each.name.endsWith(".ts"))
    .map((each) => `${each.parentPath}/${each.name}`)
    .filter((path) => !path.endsWith("sign-in-words.ts"));
  for (const path of sources) {
    assert.doesNotMatch(readFileSync(path, "utf-8"), LITERAL_END, path);
  }
});

/** How web-sessions settles a hand-over, as its `receiveBridgeAnswer` and `runHandOver` do. */
const settledAs = [
  ["expired", { state: "expired" }, ENDS.tabUnseen("X")],
  ["stopped", { state: "cancelled" }, ENDS.tabStopped("X")],
  // A tab web-sessions can no longer read: the person closed it, or iii's browser stopped.
  [
    "closed",
    { reason: "the hand-over could not be completed", state: "refused" },
    ENDS.tabClosed("X"),
  ],
  [
    "off the done page",
    {
      reason: "the tab left the site's sign-in page before cookies were read",
      state: "refused",
    },
    ENDS.tabLeft("X"),
  ],
  [
    "without a cookie",
    { reason: "missing or ambiguous cookie fields: ct0", state: "refused" },
    ENDS.tabLeft("X"),
  ],
  [
    "unreached",
    { reason: "the bridge could not be reached", state: "refused" },
    ENDS.unreachable("X"),
  ],
  [
    "refused as locked",
    {
      reason: "the bridge refused the sign-in (HTTP 403)",
      state: "refused",
      status: 403,
    },
    refusedWith("X", 403),
  ],
  [
    "submitted with no next step",
    { state: "submitted", status: 200 },
    ENDS.noNext("X"),
  ],
  // The bridge answers its PIN step again by the txn_id: another type than web-sessions saw.
  [
    "submitted as complete, the bridge then answering its PIN step",
    { next: { type: "complete" }, state: "submitted", status: 200 },
    ENDS.unexpected("X"),
  ],
  // The same type, another step id.
  [
    "submitted as another step",
    {
      next: { step_id: `${PREFIX}other`, type: "user_input" },
      state: "submitted",
      status: 200,
    },
    ENDS.unexpected("X"),
  ],
] as const;

for (const [what, settled, words] of settledAs) {
  test(`a hand-over ${what} ends the sign-in saying so, and stops the login`, async () => {
    const { advance, paths, web } = await xBrowser();
    const first = await advance(row);
    assert.ok("browser" in first);
    web.settle({ id: "hand-over-1", ...settled });
    const ended = await advance({ ...row, sign_in_id: first.sign_in_id });
    assert.deepEqual(ended, { refused: { why: words } });
    shownAsItIs(words);
    assert.equal(paths.at(-1), "/login/cancel/attempt");
  });
}

test("a PIN X refuses ends in what it means, its status only on the wide event", async () => {
  const { advance, events, web } = await xBrowser();
  const first = await advance(row);
  assert.ok("browser" in first);
  const sign = { ...row, sign_in_id: first.sign_in_id };
  await web.submit();
  await advance(sign);
  const ended = await advance({ ...sign, input: { pin: "0000" } });
  assert.deepEqual(ended, { refused: { why: refusedWith("X", 403) } });
  assert.match(eventText(events), /"refused_status":403/u);
});

test("X refusing the cookies with its own dotted code is told by its status, which web-sessions keeps when it drops the code", async () => {
  const { advance, events, web } = await xBrowser({
    afterCookies: "bad_cookies",
  });
  const first = await advance(row);
  assert.ok("browser" in first);
  await web.submit();
  const ended = await advance({ ...row, sign_in_id: first.sign_in_id });
  assert.deepEqual(ended, { refused: { why: refusedWith("X", 401) } });
  assert.match(ended.refused.why, /sign in to X there again/u);
  const logged = eventText(events);
  assert.match(logged, /"hand_over_status":401/u);
  // FI.MAU.TWITTER.BAD_COOKIES never reaches this worker: web-sessions passes on no dotted code.
  assert.doesNotMatch(logged, /BAD_COOKIES/u);
});

test("a network that finishes on the cookies alone gets its account: the login is read again from the bridge by the cookies step's txn_id", async () => {
  const { advance, paths, web } = await xBrowser({ afterCookies: "complete" });
  const first = await advance(row);
  assert.ok("browser" in first);
  await web.submit();
  const done = await advance({ ...row, sign_in_id: first.sign_in_id });
  assert.deepEqual(done, { done: { id: LOGIN, name: "example" } });
  const step = `/login/step/attempt/${PREFIX}enter_cookies/cookies`;
  assert.deepEqual(
    paths.filter((each) => each === step),
    [step, step]
  );
});

test("a hand-over web-sessions no longer holds ends the sign-in at once, saying so, rather than asking to try again", async () => {
  const { advance, paths, web } = await xBrowser();
  const first = await advance(row);
  assert.ok("browser" in first);
  web.vanish();
  const ended = await advance({ ...row, sign_in_id: first.sign_in_id });
  assert.deepEqual(ended, { refused: { why: ENDS.tabLost("X") } });
  assert.equal(paths.at(-1), "/login/cancel/attempt");
});

for (const [opens, words] of [
  // web-sessions cannot read the bridge's secret: nothing changes until someone sets it up.
  [
    { SiteUnavailable: "the bridge credential could not be resolved" },
    ENDS.notSetUp("X"),
  ],
  [{ SiteUnavailable: "the bridge credential is empty" }, ENDS.notSetUp("X")],
  // iii's browser did not open the tab or its page: may open next time.
  [
    { SiteUnavailable: "the private tab could not be opened" },
    ENDS.tabNotNow("X"),
  ],
  [
    { SiteUnavailable: "the sign-in page could not be opened" },
    ENDS.tabNotNow("X"),
  ],
  ["UnknownSite", ENDS.notSetUp("X")],
  ["NotAllowed", ENDS.notSetUp("X")],
] as const) {
  test(`a tab web-sessions does not open (${JSON.stringify(opens)}) says whether trying again can help`, async () => {
    const { advance, paths } = await xBrowser({ opens });
    const ended = await advance(row);
    assert.deepEqual(ended, { refused: { why: words } });
    assert.equal(paths.at(-1), "/login/cancel/attempt");
  });
}

/** The worker as it starts again: its modules loaded afresh, nothing of a sign-in in memory. */
const restarted = async () => {
  vi.resetModules();
  const fresh = await import("../../src/sign-in.ts");
  assert.notEqual(fresh.letGoOfLeft, running.letGoOfLeft);
  return fresh;
};

test("a worker that restarts while the tab is open cancels the hand-over it left, closing the tab, and stops the login", async () => {
  const { advance, paths, run, web } = await xBrowser();
  const first = await advance(row);
  assert.ok("browser" in first);
  const fresh = await restarted();
  await run(fresh.letGoOfLeft);
  assert.deepEqual(web.cancelled, ["hand-over-1"]);
  assert.equal(paths.at(-1), "/login/cancel/attempt");
  // Let go of once: the next sweep finds nothing left.
  await run(fresh.letGoOfLeft);
  assert.deepEqual(web.cancelled, ["hand-over-1"]);
});

test("a worker that restarts after the tab finished the login ends that login by its id, which no name keeps", async () => {
  const { advance, paths, run, web } = await xBrowser({
    afterCookies: "complete",
  });
  const first = await advance(row);
  assert.ok("browser" in first);
  await web.submit();
  const fresh = await restarted();
  await run(fresh.letGoOfLeft);
  assert.ok(paths.includes(`/logout/${LOGIN}`), JSON.stringify(paths));
});

for (const [what, cookies, words] of [
  [
    "on a page off X's own site",
    { ...enterCookies.cookies, url: "https://login.example.org/i/flow/login" },
    ENDS.offSite("X"),
  ],
  [
    "asking for a browser of its own name",
    { ...enterCookies.cookies, user_agent: "Mozilla/5.0" },
    ENDS.asksAgent("X"),
  ],
  [
    "asking for a page nobody sees",
    { ...enterCookies.cookies, hidden: true },
    ENDS.asksHidden("X"),
  ],
] as const) {
  test(`a cookies step ${what} ends before any tab opens`, async () => {
    const { advance, web } = await xBrowser({
      first: { ...enterCookies, cookies },
    });
    assert.deepEqual(await advance(row), { refused: { why: words } });
    assert.deepEqual(web.started, []);
  });
}

test("a cookie the bridge names on a domain of its own is handed over on that domain", async () => {
  // bridgev2's LoginCookieFieldSource carries `cookie_domain` (mautrix-go v0.31.0 bridgev2/login.go L255).
  const { advance, web } = await xBrowser({
    first: {
      ...enterCookies,
      cookies: {
        ...enterCookies.cookies,
        fields: [
          {
            id: "auth_token",
            required: true,
            sources: [
              { cookie_domain: "x.com", name: "auth_token", type: "cookie" },
            ],
          },
        ],
      },
    },
  });
  assert.ok("browser" in (await advance(row)));
  assert.deepEqual(web.started[0]?.fields, [
    { domain: "x.com", from: "cookie", key: "auth_token", name: "auth_token" },
  ]);
});
