// Whoever hears that an account lost its sign-in has to find it. Without a
// list of the slots, as in the packaged pool, the message can only say where.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { Effect } from "effect";
import { afterAll, beforeEach, test } from "vitest";

import { directory } from "./support/monitor-history.ts";
import { first, fixture, held, slot } from "./support/notice-pool.ts";

const roster = path.join(directory, "sign-in-roster.json");
const listed = (names: readonly string[]) => {
  writeFileSync(roster, JSON.stringify(names), { mode: 0o600 });
};
process.env.POOL_WATCH_ROSTER_FILE = roster;
beforeEach(() => {
  listed([]);
});
afterAll(() => {
  delete process.env.POOL_WATCH_ROSTER_FILE;
});

const serving = { status: "connected" };
const where = `See "accountsOut" in the operator report for which one.`;

/** What is sent while the account is in this state for five minutes. */
const told = async (state: { status: string }, provider?: string) => {
  const { client, connect, messages } = await fixture(provider);
  await Effect.runPromise(
    Effect.gen(function* lost() {
      const { sample, send } = yield* connect;
      for (let i = 0; i < 5; i += 1) {
        yield* sample(i, state, serving);
        yield* send;
        yield* send;
      }
    }).pipe(Effect.provide(client))
  );
  return messages.map((text) => text.split("\n")[0]);
};

test("a disconnect without a known slot says where to look, once", async () => {
  assert.deepEqual(await told({ status: "disconnected" }), [
    `CRITICAL · codex · opened. Slot disconnected. ${where} Sign in: https://example.org/sign-in`,
  ]);
});

test("so does an interrupted renewal, before what to do about it", async () => {
  assert.deepEqual(await told(held(first)), [
    `CRITICAL · codex · opened. Slot disconnected. Credential renewal was interrupted. ${where} Disconnect it with pools admin disconnect, then sign in again at https://example.org/sign-in`,
  ]);
});

test("a slot that is known is named, and needs no report", async () => {
  listed([slot.account, "peer"]);
  assert.deepEqual(await told({ status: "disconnected" }), [
    "CRITICAL · codex · opened. Slot private-slot disconnected. Sign in: https://example.org/sign-in",
  ]);
});

// All that is told when the provider refuses a sign-in between two renewals.
test.each(["unavailable", "missing_permission", "unknown_quota"])(
  "readings that fail (%s) say where to look first, and promise nothing",
  async (status) => {
    assert.deepEqual(await told({ status }), [
      'CRITICAL · codex · opened. Readings stale or unavailable. Look first at "accountsOut" in the operator report: an account may need a new sign-in.',
    ]);
  }
);

// A Claude account also fails to read until its usage page answers for the first
// time. It is not in the first list then, unless its sign-in was refused as well.
test("for Claude they also say which account no new sign-in helps", async () => {
  assert.deepEqual(await told({ status: "unavailable" }, "claude"), [
    `CRITICAL · claude · opened. Readings stale or unavailable. Look first at "accountsOut" in the operator report: an account there may need a new sign-in. One that is only in "usagePages", with "answered": false, waits for Claude's usage page. Leave it alone: a new sign-in does not help.`,
  ]);
});

test("an account that an administrator signed out is still no reason for a message", async () => {
  const signedOut = {
    status: "unavailable",
    hold: { kind: "admin_disconnected" as const },
  };
  assert.deepEqual(await told(signedOut), []);
});
