import assert from "node:assert/strict";

import { Cause, Exit } from "effect";
import { eventText } from "iii-effect";
import { test } from "vitest";

import { plain } from "../../../connect/src/steps-words.ts";
import { signInsHeld } from "../../src/sign-in.ts";
import {
  COOKIE_MARKER,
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
  [
    "expired",
    /^The X sign-in in the browser wasn't seen to finish; start again\.$/u,
  ],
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

/** X's row as connect keeps it, for connect's own check of the words a row shows. */
const xRow = {
  accounts: "one",
  id: row.service,
  kept: "on_machine",
  name: "X",
  worker: "messages-bridges",
} as const;

/**
 * What the sign-ins held in memory keep, as text: every field of each, its Map and Set listed. The
 * background wait at the bridge is left out: a fiber holds no field, and X's sign-in starts none.
 */
const heldText = () =>
  JSON.stringify(
    signInsHeld().map(({ fields, made, waiting: _waiting, ...rest }) => ({
      ...rest,
      fields: [...fields.entries()],
      made: [...made],
    }))
  );

/** A failed step's failure, as the caller sees it and as it would be printed. */
const failureText = (exit: Exit.Exit<unknown, unknown>) => {
  assert.ok(Exit.isFailure(exit));
  return `${Cause.pretty(exit.cause)} ${JSON.stringify(Cause.squash(exit.cause))}`;
};

/** Whether `text` holds `marker` with no letter or digit beside it: a PIN inside a longer number is not it. */
const holds = (text: string, marker: string) =>
  new RegExp(`(?<![A-Za-z0-9])${marker}(?![A-Za-z0-9])`, "u").test(text);

for (const [name, marker] of [
  ["the X Chat PIN", PIN],
  ["a cookie's value", COOKIE_MARKER],
] as const) {
  test(`${name} reaches only the bridge: no answer to connect, wide event, state or sign-in in memory holds it after a sign-in that finished`, async () => {
    const { advance, cookiesSent, events, pinsSent, stateCalls, web } =
      await xBrowser();
    const answers: unknown[] = [];
    const first = await advance(row);
    answers.push(first);
    assert.ok("browser" in first);
    const sign = { ...row, sign_in_id: first.sign_in_id };
    await web.submit();
    answers.push(await advance(sign));
    assert.ok(!holds(heldText(), marker));
    answers.push(await advance({ ...sign, input: { pin: PIN } }));
    assert.deepEqual(answers.at(-1), { done: { id: LOGIN, name: "example" } });
    // It went where it belongs, and only there.
    assert.ok(holds(JSON.stringify([cookiesSent, pinsSent]), marker));
    // What the worker handed web-sessions names the cookies and the secret's reference alone.
    assert.ok(!holds(JSON.stringify(web.started), marker));
    assert.ok(!holds(JSON.stringify(answers), marker));
    assert.ok(!holds(eventText(events), marker));
    assert.ok(!holds(JSON.stringify(stateCalls), marker));
    assert.ok(!holds(heldText(), marker));
  });
}

test("the X Chat PIN is kept nowhere after its step: not in state, the sign-in held in memory, an answer, a failure or a wide event, when X takes it as wrong and then stops answering", async () => {
  const { advance, closeBridge, events, pinsSent, stateCalls, tryStep, web } =
    await xBrowser(enterCookies, "tab", 1);
  const first = await advance(row);
  assert.ok("browser" in first);
  const sign = { ...row, sign_in_id: first.sign_in_id };
  await web.submit();
  await advance(sign);
  // X answers a wrong PIN with its PIN step again (login.go L919-L935): the sign-in goes on.
  const again = await advance({ ...sign, input: { pin: PIN } });
  assert.deepEqual(again, {
    ask: [{ kind: "password", label: "4-digit X Chat PIN", name: "pin" }],
    sign_in_id: first.sign_in_id,
  });
  assert.ok(!holds(heldText(), PIN));
  // The bridge stops answering as the PIN is typed again: the step fails, holding none of it.
  closeBridge();
  const failed = await tryStep({ ...sign, input: { pin: PIN } });
  const failure = failureText(failed);
  assert.match(failure, /StepUnavailable/u);
  assert.ok(!holds(failure, PIN));
  assert.ok(!holds(heldText(), PIN));
  assert.ok(!holds(JSON.stringify(again), PIN));
  assert.ok(!holds(eventText(events), PIN));
  assert.ok(!holds(JSON.stringify(stateCalls), PIN));
  // Only the bridge's PIN submit ever had it, once for the try it answered.
  assert.deepEqual(pinsSent, [{ pin: PIN }]);
});

test("cookie values handed straight to the bridge are in no failure when the bridge stops answering after taking them", async () => {
  const {
    advance,
    closeBridge,
    cookiesSent,
    events,
    stateCalls,
    tryStep,
    web,
  } = await xBrowser();
  const first = await advance(row);
  assert.ok("browser" in first);
  await web.submit();
  assert.deepEqual(cookiesSent, [COOKIES]);
  closeBridge();
  const failed = await tryStep({ ...row, sign_in_id: first.sign_in_id });
  const failure = failureText(failed);
  assert.match(failure, /StepUnavailable/u);
  for (const text of [
    failure,
    eventText(events),
    JSON.stringify(stateCalls),
    heldText(),
  ]) {
    assert.ok(!holds(text, COOKIE_MARKER));
  }
});

for (const [opens, words] of [
  [
    "SiteUnavailable",
    "X's sign-in page could not be opened in iii's browser just now; try again.",
  ],
  ["UnknownSite", "X's browser sign-in is not set up on this machine yet."],
] as const) {
  test(`a tab web-sessions cannot open (${opens}) ends in words connect shows as they are`, async () => {
    const { advance, paths } = await xBrowser(enterCookies, opens);
    const ended = await advance(row);
    assert.deepEqual(ended, { refused: { why: words } });
    assert.ok(plain(words, xRow));
    assert.equal(paths.at(-1), "/login/cancel/attempt");
  });
}

/** The hand-over's settled states, as web-sessions' contract lets it answer them. */
const settledAs = [
  { id: "hand-over-1", state: "expired" },
  { id: "hand-over-1", state: "cancelled" },
  { errcode: "M_FORBIDDEN", id: "hand-over-1", state: "refused", status: 403 },
  // Submitted, with no next step named.
  { id: "hand-over-1", state: "submitted", status: 200 },
  // Submitted and done, with no login named.
  {
    id: "hand-over-1",
    next: { type: "complete" },
    state: "submitted",
    status: 200,
  },
  // Submitted, naming a next step other than the one the bridge then answers.
  {
    id: "hand-over-1",
    next: { step_id: `${PREFIX}other`, type: "user_input" },
    state: "submitted",
    status: 200,
  },
] as const;

for (const settled of settledAs) {
  test(`a browser sign-in that ends as ${JSON.stringify("next" in settled ? settled.next : settled.state)} says so in words connect shows as they are`, async () => {
    const { advance, web } = await xBrowser();
    const first = await advance(row);
    assert.ok("browser" in first);
    web.settle(settled);
    const ended = await advance({ ...row, sign_in_id: first.sign_in_id });
    assert.ok("refused" in ended);
    assert.ok(plain(ended.refused.why, xRow), ended.refused.why);
  });
}
