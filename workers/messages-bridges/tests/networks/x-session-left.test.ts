// A sign-in in X's tab that got as far as X's own session and did not finish: the row says for a day
// that one may be left at X, and where to end it. Stand-ins and their sources are in ./x-browser.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { call, eventText } from "iii-effect";
import { stateList, stateSet } from "iii-effect/state";
import { test, vi } from "vitest";

import { plain } from "../../../connect/src/steps-words.ts";
import { notingReached } from "../../src/sign-in-browser.ts";
import { keepHandOver } from "../../src/sign-in-hand-overs.ts";
import { forgetOldLeft, isLeft } from "../../src/sign-in-left.ts";
import { goesOn, lookAtTabs, signInFor } from "../../src/sign-in-registry.ts";
import { X_SESSION_LEFT } from "../../src/sign-in-words.ts";
import {
  COOKIE_MARKER,
  COOKIES,
  LOGIN,
  PIN,
  row,
  xBrowser,
} from "./x-browser.ts";
import type { XBrowser } from "./x-browser.ts";

const HOUR = 3_600_000;
const SECOND = randomUUID();
/** Where the worker keeps which login a name has (sign-in-state.ts). */
const KEPT_SCOPE = "messages-bridges-accounts";
/** Where it notes the sessions left (sign-in-left.ts). */
const LEFT_SCOPE = "messages-bridges-sessions-left";

type X = Awaited<ReturnType<typeof xBrowser>>;

/** X's stand-ins with tabs of ids no other test has, as web-sessions gives them. */
const onX = async (given: Pick<XBrowser, "own"> = {}) =>
  await xBrowser({ ...given, tabs: randomUUID() });

const says = async (x: X) => await x.run(isLeft("twitter", goesOn));

/** The tab's cookies went to the bridge, and the worker read how that ended. */
const throughTheTab = async (x: X) => {
  const first = await x.advance(row);
  assert.ok("browser" in first);
  await x.web.submit();
  const next = await x.advance({ ...row, sign_in_id: first.sign_in_id });
  return { id: first.sign_in_id, next };
};

test("the sentence is one connect shows as it is", () => {
  const xRow = {
    accounts: "one",
    id: row.service,
    kept: "on_machine",
    name: "X",
    worker: "messages-bridges",
  } as const;
  assert.ok(plain(X_SESSION_LEFT, xRow));
});

test("a PIN question closed leaves a session at X, said once the sign-in is over and not before", async () => {
  const x = await onX();
  const { id, next } = await throughTheTab(x);
  assert.ok("ask" in next);
  assert.equal(await says(x), false);
  await x.stop(id);
  assert.equal(await says(x), true);
  assert.ok(!JSON.stringify(x.stateCalls).includes(COOKIE_MARKER));
  assert.ok(!eventText(x.events).includes(COOKIE_MARKER));
});

test("a sign-in that finishes leaves nothing to say", async () => {
  const x = await onX();
  const { id, next } = await throughTheTab(x);
  assert.ok("ask" in next);
  const done = await x.advance({ ...row, input: { pin: PIN }, sign_in_id: id });
  assert.ok("done" in done);
  assert.equal(await says(x), false);
});

test("a tab closed before X had a session, or a sign-in cancelled in it, leaves nothing to say", async () => {
  const closed = await onX();
  const first = await closed.advance(row);
  assert.ok("browser" in first);
  closed.web.settle({
    id: "any",
    reason: "the hand-over could not be completed",
    state: "refused",
  });
  await closed.advance({ ...row, sign_in_id: first.sign_in_id });
  assert.equal(await says(closed), false);

  const cancelled = await onX();
  const open = await cancelled.advance(row);
  assert.ok("browser" in open);
  await cancelled.stop(open.sign_in_id);
  assert.equal(await says(cancelled), false);
});

test("the sign-in of the person's own browser is theirs, so a PIN question closed says nothing", async () => {
  const x = await onX({ own: JSON.stringify(COOKIES) });
  const asked = await x.advance(row);
  assert.ok("ask" in asked);
  await x.stop(asked.sign_in_id);
  assert.equal(await says(x), false);
});

test("a later sign-in that finishes ends no earlier session, which is still said", async () => {
  const x = await onX();
  const { id } = await throughTheTab(x);
  await x.stop(id);
  const again = await throughTheTab(x);
  const done = await x.advance({
    ...row,
    input: { pin: PIN },
    sign_in_id: again.id,
  });
  assert.ok("done" in done, JSON.stringify(done));
  assert.equal(await says(x), true);
});

test("a worker that restarts at the PIN question still says it, for a day", async () => {
  const x = await onX();
  const { next } = await throughTheTab(x);
  assert.ok("ask" in next);
  vi.resetModules();
  const registry = await import("../../src/sign-in-registry.ts");
  const left = await import("../../src/sign-in-left.ts");
  const at = async (hours: number) =>
    await x.run(
      TestClock.setTime(Date.now() + hours * HOUR).pipe(
        Effect.andThen(left.forgetOldLeft),
        Effect.andThen(left.isLeft("twitter", registry.goesOn)),
        Effect.provide(TestClock.layer())
      )
    );
  assert.equal(await at(0), true);
  assert.equal(await at(23), true);
  assert.equal(await at(25), false);
  // Forgotten for good, not only left out.
  assert.equal(await at(0), false);
});

test.each([
  "the tab left the site's sign-in page before cookies were sent",
  "missing or ambiguous cookie fields: ct0",
  "the bridge could not be reached",
])(
  "a tab that had signed in at X leaves a session even where it ended with: %s",
  async (reason) => {
    const x = await onX();
    const first = await x.advance(row);
    assert.ok("browser" in first);
    x.web.settle({ id: "any", reason, state: "refused" });
    const ended = await x.advance({ ...row, sign_in_id: first.sign_in_id });
    assert.ok("refused" in ended);
    assert.equal(await says(x), true);
  }
);

test("a sign-in as an account connected here already goes on with this very session, so nothing says to end it", async () => {
  const x = await onX();
  await x.run(
    call(stateSet, {
      key: `${row.service}/work`,
      scope: KEPT_SCOPE,
      value: { login: LOGIN, network: "twitter" },
    })
  );
  const { id, next } = await throughTheTab(x);
  assert.ok("ask" in next);
  const ended = await x.advance({
    ...row,
    input: { pin: PIN },
    sign_in_id: id,
  });
  assert.ok("refused" in ended);
  assert.match(ended.refused.why, /already connected here/u);
  assert.equal(await says(x), false);
});

test("a tab finished after connect's page was closed is known before web-sessions forgets it", async () => {
  const x = await onX();
  const first = await x.advance(row);
  assert.ok("browser" in first);
  await x.run(lookAtTabs);
  const sign = signInFor(first.sign_in_id);
  assert.ok(sign !== undefined);
  assert.equal(sign.reached, undefined);
  await x.web.submit();
  await x.run(lookAtTabs);
  x.web.vanish();
  // Still held, so it might go on; once nobody can finish it any more, it is said without a sweep.
  assert.equal(await says(x), false);
  Object.assign(sign, { startedAt: Date.now() - HOUR });
  assert.equal(await says(x), true);
});

test("a second tab of one sign-in leaves the first one's session, though the login is kept", async () => {
  const x = await onX();
  const { id, next } = await throughTheTab(x);
  assert.ok("ask" in next);
  const sign = signInFor(id);
  const first = sign?.lastTab;
  assert.ok(sign !== undefined && first !== undefined);
  // The bridge asked for its cookies again, and another tab brought them.
  await x.run(
    notingReached(
      sign,
      { id: SECOND, signIn: id },
      { id: SECOND, state: "submitted" }
    )
  );
  const done = await x.advance({ ...row, input: { pin: PIN }, sign_in_id: id });
  assert.ok("done" in done);
  assert.equal(await says(x), true);
  const left = await x.run(call(stateList, { scope: LEFT_SCOPE }));
  assert.equal(left.length, 1);
  assert.ok(JSON.stringify(left).includes(first));
});

/** One sign-in through a tab, kept, and the tab's id. */
const kept = async () => {
  const x = await onX();
  const { id, next } = await throughTheTab(x);
  assert.ok("ask" in next);
  const tab = signInFor(id)?.lastTab;
  assert.ok(tab !== undefined);
  const done = await x.advance({ ...row, input: { pin: PIN }, sign_in_id: id });
  assert.ok("done" in done);
  assert.equal(await says(x), false);
  return { id, tab, x };
};

test("a note written late, once the login is kept, is never said and goes with the next sweep", async () => {
  const { id, tab, x } = await kept();
  const late = {
    at: Date.now(),
    hand_over: tab,
    network: "twitter",
    sign_in: id,
  };
  await x.run(call(stateSet, { key: tab, scope: LEFT_SCOPE, value: late }));
  assert.equal(await says(x), false);
  await x.run(forgetOldLeft);
  assert.deepEqual(await x.run(call(stateList, { scope: LEFT_SCOPE })), []);
});

test("a tab still listed after its login was kept is not noted by a later look", async () => {
  const { id, tab, x } = await kept();
  await x.run(
    keepHandOver(id, "twitter", tab, {
      login_id: "attempt",
      step_id: "cookies",
      type: "cookies",
    })
  );
  await x.run(lookAtTabs);
  assert.equal(await says(x), false);
  assert.deepEqual(await x.run(call(stateList, { scope: LEFT_SCOPE })), []);
});
