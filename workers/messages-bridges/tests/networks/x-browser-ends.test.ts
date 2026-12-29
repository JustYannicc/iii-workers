// How X's browser sign-in ends, and what the person reads when it does: every sentence a sign-in
// can end with passes connect's own check of what a row may show (plain(), no address, no worker or
// bridge words) and holds no machine code; each way a hand-over ends at web-sessions is told as what
// happened; and a worker that restarts lets go of the hand-overs it left. The stand-ins are those of
// ./x-browser.ts, where each shape's source is named.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Effect, Exit, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { eventText } from "iii-effect";
import { test, vi } from "vitest";

import { plain } from "../../../connect/src/steps-words.ts";
import { networkOf } from "../../src/networks/index.ts";
import { twitter } from "../../src/networks/twitter.ts";
import { settings } from "../../src/settings.ts";
import { keptHandOvers } from "../../src/sign-in-hand-overs.ts";
import * as running from "../../src/sign-in-registry.ts";
import {
  CANNOT_START,
  ENDS,
  pinRetry,
  refusedWith,
  sameLogin,
  secondAccount,
  STATUSES_SAID,
} from "../../src/sign-in-words.ts";
import {
  enterCookies,
  LOGIN,
  OWN,
  PIN,
  PREFIX,
  row,
  xBrowser,
} from "./x-browser.ts";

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
  for (const network of ["whatsapp", "twitter"].map(networkOf)) {
    shownAsItIs(secondAccount(network), network.label);
    shownAsItIs(sameLogin(network, "work"), network.label);
  }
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
  for (const left of [undefined, "1", "9"]) {
    shownAsItIs(pinRetry(left));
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

// Both provisioning APIs check the token and login permissions before any network step.
for (const { name, id } of ROWS) {
  for (const [status, errcode, expected] of [
    [401, "M_UNKNOWN_TOKEN", "is not set up on this machine yet"],
    [403, "M_FORBIDDEN", "is not set up on this machine yet"],
    [403, "FI.MAU.BRIDGE.TOO_MANY_LOGINS", "Remove an existing account first"],
    [400, "M_BAD_JSON", "did not take the sign-in"],
    [404, "M_NOT_FOUND", "did not take the sign-in"],
    [410, "FI.MAU.BRIDGE.LOGIN_TIMED_OUT", "ran out of time"],
    [426, "M_UNKNOWN", "did not take the sign-in"],
    [429, "M_LIMIT_EXCEEDED", undefined],
    [502, "M_UNKNOWN", undefined],
    [503, "M_UNKNOWN", undefined],
  ] as const) {
    test(`${name} direct ${status} (${errcode}) does not diagnose a browser or account problem`, async () => {
      const { tryStep } = await xBrowser({
        flowsFailure: { errcode, status },
        network: name === "X" ? "twitter" : "whatsapp",
      });
      const exit = await tryStep({ ...row, service: id });
      if (expected === undefined) {
        assert.ok(Exit.isFailure(exit));
        assert.match(JSON.stringify(exit), /StepUnavailable/u);
        return;
      }
      assert.ok(Exit.isSuccess(exit) && "refused" in exit.value);
      const { why } = exit.value.refused;
      shownAsItIs(why, name);
      assert.ok(why.includes(name) && why.includes(expected), why);
      assert.doesNotMatch(why, /browser|locked|suspended/iu);
    });
  }
}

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
    "refused for a missing permission",
    { errcode: "M_FORBIDDEN", state: "refused", status: 403 },
    ENDS.setup("X"),
  ],
  [
    "refused for a rejected credential",
    { errcode: "M_UNKNOWN_TOKEN", state: "refused", status: 401 },
    ENDS.setup("X"),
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
    "submitted as another type",
    { next: { type: "display_and_wait" }, state: "submitted", status: 200 },
    ENDS.unexpected("X"),
  ],
  [
    "complete without an account id",
    { next: { type: "complete" }, state: "submitted", status: 200 },
    ENDS.whichAccount("X"),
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

test("X Chat locked after the last guess directs the person to X", async () => {
  const { advance, events, web } = await xBrowser();
  const first = await advance(row);
  assert.ok("browser" in first);
  const sign = { ...row, sign_in_id: first.sign_in_id };
  await web.submit();
  await advance(sign);
  const ended = await advance({
    ...sign,
    input: { pin: String(Number(PIN) - 1) },
  });
  assert.ok("refused" in ended);
  shownAsItIs(ended.refused.why);
  assert.match(ended.refused.why, /X Chat is locked.*Check X Chat in X first/u);
  assert.doesNotMatch(ended.refused.why, /start again/iu);
  assert.match(eventText(events), /"refused_status":403/u);
});

// mautrix-twitter v0.2609.0 pkg/connector/login.go:281-305,941-955,1033-1051.
for (const [status, code, advice] of [
  [400, "JUICEBOX_NOT_REGISTERED", /Set up your X Chat PIN in X/u],
  [400, "JUICEBOX_INVALID_AUTH", /check your X Chat PIN in X/iu],
  [426, "JUICEBOX_UPGRADE_REQUIRED", /update/iu],
  [429, "JUICEBOX_RATE_LIMITED", undefined],
  [503, "JUICEBOX_TRANSIENT", undefined],
] as const) {
  test(`an X PIN refusal (${code}) tells the person what can help`, async () => {
    const { advance, tryStep, web } = await xBrowser({
      pinFailure: { errcode: `FI.MAU.TWITTER.${code}`, status },
    });
    const first = await advance(row);
    assert.ok("browser" in first);
    await web.submit();
    const sign = { ...row, sign_in_id: first.sign_in_id };
    await advance(sign);
    const submit = { ...sign, input: { pin: PIN } };
    if (advice === undefined) {
      const result = await tryStep(submit);
      assert.ok(Exit.isFailure(result));
      assert.match(JSON.stringify(result), /StepUnavailable/u);
    }
    const ended = await advance(submit);
    assert.ok("refused" in ended);
    shownAsItIs(ended.refused.why);
    assert.match(ended.refused.why, advice ?? /did not take the sign-in/u);
  });
}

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

test("a network that finishes on cookies alone gets its account without replaying a deleted process", async () => {
  const { advance, connected, paths, web } = await xBrowser({
    afterCookies: "complete",
  });
  const first = await advance(row);
  assert.ok("browser" in first);
  await web.submit();
  const done = await advance({ ...row, sign_in_id: first.sign_in_id });
  assert.ok(connected());
  assert.deepEqual(done, { done: { id: LOGIN, name: "@example" } });
  const step = `/login/step/attempt/${PREFIX}enter_cookies/cookies`;
  assert.deepEqual(
    paths.filter((each) => each === step),
    [step]
  );
});

test("a hand-over web-sessions no longer holds ends the sign-in at once, saying so, rather than asking to try again", async () => {
  const { advance, paths, web } = await xBrowser();
  const first = await advance(row);
  assert.ok("browser" in first);
  web.vanish();
  const ended = await advance({ ...row, sign_in_id: first.sign_in_id });
  assert.deepEqual(ended, { refused: { why: ENDS.tabLost("X") } });
  assert.doesNotMatch(ended.refused.why, /restart/iu);
  assert.equal(paths.at(-1), "/login/cancel/attempt");
});

for (const [opens, words] of [
  [{ SiteUnavailable: "setup" }, ENDS.notSetUp("X")],
  [{ SiteUnavailable: "temporary" }, ENDS.tabNotNow("X")],
  [{ SiteUnavailable: undefined }, ENDS.tabNotNow("X")],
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
  const fresh = await import("../../src/sign-in-registry.ts");
  assert.notEqual(fresh.letGoOfLeft, running.letGoOfLeft);
  return fresh;
};

test("the worker starts its sign-in sweep and its looks at the connections", () => {
  const entry = readFileSync("src/index.ts", "utf-8");
  assert.match(
    entry,
    /runMain\(\s*Layer\.mergeAll\([^)]+\)[^)]*\bsweeping\s*,/u
  );
  assert.match(
    entry,
    /runMain\(\s*Layer\.mergeAll\([^)]+\)[^)]*\bwatchingHealth\s*,/u
  );
  assert.match(
    entry,
    /runMain\(\s*Layer\.mergeAll\([^)]+\)[^)]*\bwatchingTabs\s*,/u
  );
});

test("fresh settings give abandoned hand-overs 24 hours", () => {
  assert.equal(Schema.decodeUnknownSync(settings.schema)({}).handOverHours, 24);
});

/** Build one of the real startup layers and wait until its first round is over and it sleeps. */
const firstRound = (
  layer: typeof running.sweeping | typeof running.watchingTabs,
  minutes: number
) =>
  Effect.scoped(
    Effect.gen(function* start() {
      const clock = yield* TestClock.testClockWith(Effect.succeed);
      yield* Layer.build(layer);
      yield* Effect.promise(async () => {
        await vi.waitFor(
          () => {
            const { sleeps, timestamp } = clock.stateUnsafe();
            assert.ok(
              sleeps.some(([until]) => until === timestamp + minutes * 60_000)
            );
          },
          { timeout: 10_000 }
        );
      });
    })
  ).pipe(Effect.provide(TestClock.layer()));

const firstSweep = (worker: typeof running) => firstRound(worker.sweeping, 30);
/** The look every few minutes, which also deletes what waits unused. */
const firstLook = firstRound(running.watchingTabs, 5);

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

test("a sign-in from the person's browser that nobody used is deleted after ten minutes, and a newer one stays", async () => {
  // Its age is read against the real clock, as iii's secrets says when it was written.
  const { deleted, run, send } = await xBrowser();
  send("made up", minutesAgo(9));
  await run(firstLook);
  assert.deepEqual(deleted, []);
  send("made up", minutesAgo(11));
  await run(firstLook);
  assert.deepEqual(deleted, [JSON.stringify({ name: OWN })]);
});

test("no such sign-in is looked for on a network without a browser sign-in", async () => {
  const { deleted, run, send } = await xBrowser({ network: "whatsapp" });
  send("made up", new Date(0));
  await run(firstLook);
  assert.deepEqual(deleted, []);
});

test("the startup sweep skips a live sign-in and cancels the same hand-over after restart", async () => {
  const { advance, paths, run, web } = await xBrowser();
  const first = await advance(row);
  assert.ok("browser" in first);
  await run(firstSweep(running));
  assert.deepEqual(web.cancelled, []);
  assert.ok(!paths.includes("/login/cancel/attempt"));
  assert.deepEqual(
    await advance({ ...row, sign_in_id: first.sign_in_id }),
    first
  );
  await run(firstSweep(await restarted()));
  assert.deepEqual(web.cancelled, ["hand-over-1"]);
  assert.ok(paths.includes("/login/cancel/attempt"));
});

test("an old hand-over is forgotten without another cancellation attempt", async () => {
  const { advance, paths, run, web } = await xBrowser();
  assert.ok("browser" in (await advance(row)));
  const fresh = await restarted();
  await run(
    TestClock.setTime(Date.now() + 25 * 60 * 60 * 1000).pipe(
      Effect.andThen(fresh.letGoOfLeft),
      Effect.provide(TestClock.layer())
    )
  );
  assert.deepEqual(web.cancelled, []);
  assert.ok(!paths.includes("/login/cancel/attempt"));
  assert.deepEqual(await run(keptHandOvers), []);
});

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
  const { advance, connected, paths, run, web } = await xBrowser({
    afterCookies: "complete",
  });
  const first = await advance(row);
  assert.ok("browser" in first);
  await web.submit();
  const fresh = await restarted();
  await run(fresh.letGoOfLeft);
  assert.ok(paths.includes(`/logout/${LOGIN}`), JSON.stringify(paths));
  assert.equal(connected(), false);
  assert.equal(
    paths.filter((path) => path.endsWith("/cookies") && path.includes("/step/"))
      .length,
    1
  );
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
