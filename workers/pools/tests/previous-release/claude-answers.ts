// This release reads a Claude account's figures from its answers while its usage page is silent. So
// a reading can hold a limit whose period ended since, one model family that rests by itself, and an
// account that is out until its page answers. The previous release has to read all of it the same.
import assert from "node:assert/strict";

import type { Route } from "../../../../packages/pool-routing/src/index.ts";
import { checkForRestore, installed, takeOver } from "./pool.ts";
import { current } from "./release.ts";
import type { Release } from "./release.ts";
import { history, incidents, ownedBy, ticking } from "./watch.ts";
import { claudeLimits, route } from "./writer.ts";

const minute = 60_000;
const day = 1440 * minute;
// Claude works a date out anew for every answer. The previous release stores it as it came, this one
// evens it to the whole minute when it reads or stores it.
const noise = 412;
const weekEnd = (now: number) => now - (now % minute) + 3 * day;

const models = ["claude-opus-5-6", "claude-fable-5-2"];
const answered =
  (release: Release) =>
  (account: string, now: number): readonly Route[] =>
    models.map((model) => ({
      ...route(account, now),
      provider: "claude",
      model,
      // A refusal for the week of Fable leaves the account to the other families.
      healthy: model !== "claude-fable-5-2",
      windows: claudeLimits(account, now).map((window) =>
        window.bucket.endsWith("-five_hour")
          ? { ...window, remaining: 10_000, resetAt: null }
          : {
              ...window,
              remaining: 6400,
              resetAt: weekEnd(now) + (release === current ? 0 : noise),
            }
      ),
    }));
const accounts = [
  { account: "answered", status: "connected" },
  { account: "silent", status: "unknown_quota" },
];

const said = async (db: Awaited<ReturnType<typeof installed>>, by: Release) => {
  const readings = await history(db, by);
  const last = readings.at(-1);
  assert.ok(last);
  return last.routes.map(
    ({ connected, healthy, model, unavailable, windows }) => ({
      model,
      connected,
      healthy,
      unavailable,
      windows: windows.map((w) => [
        w.claudeWindow,
        w.remaining,
        w.resetAt === null ? null : w.resetAt - weekEnd(last.at),
        last.at - w.observedAt,
      ]),
    })
  );
};

/** What a release has to make of it, with the ends of the weeks so much later. */
const expected = (late: number) => [
  ...models.map((model) => ({
    model,
    connected: true,
    healthy: model !== "claude-fable-5-2",
    unavailable: undefined,
    windows: [
      ["five_hour", 10_000, null, 0],
      ["seven_day", 6400, late, 0],
      ["seven_day_fable", 6400, late, 0],
    ],
  })),
  ...models.map((model) => ({
    model,
    connected: true,
    healthy: false,
    unavailable: true,
    windows: [],
  })),
];
const stored = (by: Release, writer: Release) =>
  expected(by === current || writer === current ? 0 : noise);

export const answersAcross = async (writes: Release, reads: Release) => {
  const db = await installed();
  const owned = ownedBy(db);
  const tick = ticking(db);
  const minutes = async (release: Release) => {
    await owned(release, async (token) => {
      await tick(release, token, accounts, answered(release));
      await tick(release, token, accounts, answered(release));
    });
  };
  await minutes(writes);
  assert.deepEqual(await said(db, writes), stored(writes, writes));
  await takeOver(db, reads);
  assert.deepEqual(await said(db, reads), stored(reads, writes));
  await minutes(reads);
  assert.deepEqual(await said(db, reads), stored(reads, reads));
  await checkForRestore(db, reads);
  await takeOver(db, writes);
  assert.deepEqual(await said(db, writes), stored(writes, reads));
  // Nobody has to sign in anew for any of it.
  assert.deepEqual(await incidents(db), []);
};
