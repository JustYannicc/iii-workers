// A sign-in in X's tab that got as far as X's own session and did not finish: the row says for a day
// that one may be left at X, and where to end it. Stand-ins and their sources are in ./x-browser.ts.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { eventText } from "iii-effect";
import { test, vi } from "vitest";

import { plain } from "../../../connect/src/steps-words.ts";
import { isLeft } from "../../src/sign-in-left.ts";
import { goesOn } from "../../src/sign-in-registry.ts";
import { X_SESSION_LEFT } from "../../src/sign-in-words.ts";
import { COOKIE_MARKER, COOKIES, PIN, row, xBrowser } from "./x-browser.ts";

const HOUR = 3_600_000;

type X = Awaited<ReturnType<typeof xBrowser>>;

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
  const x = await xBrowser();
  const { id, next } = await throughTheTab(x);
  assert.ok("ask" in next);
  assert.equal(await says(x), false);
  await x.stop(id);
  assert.equal(await says(x), true);
  assert.ok(!JSON.stringify(x.stateCalls).includes(COOKIE_MARKER));
  assert.ok(!eventText(x.events).includes(COOKIE_MARKER));
});

test("a sign-in that finishes leaves nothing to say", async () => {
  const x = await xBrowser();
  const { id, next } = await throughTheTab(x);
  assert.ok("ask" in next);
  const done = await x.advance({ ...row, input: { pin: PIN }, sign_in_id: id });
  assert.ok("done" in done);
  assert.equal(await says(x), false);
});

test("a tab closed before X had a session, or a sign-in cancelled in it, leaves nothing to say", async () => {
  const closed = await xBrowser();
  const first = await closed.advance(row);
  assert.ok("browser" in first);
  closed.web.settle({
    id: "hand-over-1",
    reason: "the hand-over could not be completed",
    state: "refused",
  });
  await closed.advance({ ...row, sign_in_id: first.sign_in_id });
  assert.equal(await says(closed), false);

  const cancelled = await xBrowser();
  const open = await cancelled.advance(row);
  assert.ok("browser" in open);
  await cancelled.stop(open.sign_in_id);
  assert.equal(await says(cancelled), false);
});

test("the sign-in of the person's own browser is theirs, so a PIN question closed says nothing", async () => {
  const x = await xBrowser({ own: JSON.stringify(COOKIES) });
  const asked = await x.advance(row);
  assert.ok("ask" in asked);
  await x.stop(asked.sign_in_id);
  assert.equal(await says(x), false);
});

test("a later sign-in that finishes ends no earlier session, which is still said", async () => {
  const x = await xBrowser();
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
  const x = await xBrowser();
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
