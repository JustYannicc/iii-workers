import assert from "node:assert/strict";

import { test } from "vitest";

import { outlookOf } from "../src/capacity-outlook.ts";
import type { Outlook } from "../src/capacity-outlook.ts";
import { dryWithin, quotaRunway } from "../src/capacity-quota.ts";
import { trailWith } from "../src/capacity-trail.ts";
import type { TrailPoint } from "../src/capacity-trail.ts";
import type { CapacitySample, SampledAccount } from "../src/capacity.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-15T12:00:00.000Z");
const at = (hours: number) => new Date(NOW + hours * HOUR).toISOString();
const WEEK = 10_080;

const account = (
  used: number | undefined,
  { index = "a", resets = 100 }: { index?: string; resets?: number } = {}
): SampledAccount => ({
  available: true,
  index,
  kind: "codex",
  label: `codex-${index}`,
  quota:
    used === undefined
      ? {}
      : { long: { minutes: WEEK, resetsAt: at(resets), usedPercent: used } },
});

/** A reading an hour over the last days, by the hours before now; none where it gives none. */
const history = (
  days: number,
  accountsAt: (hours: number) => readonly SampledAccount[] | undefined
) => {
  const all: CapacitySample[] = Array.from(
    { length: days * 24 + 1 },
    (_, index) => index - days * 24
  ).flatMap((hours) => {
    const accounts = accountsAt(hours);
    return accounts === undefined ? [] : [{ accounts, at: NOW + hours * HOUR }];
  });
  let trail: readonly TrailPoint[] = [];
  for (const sample of all) {
    trail = trailWith(trail, sample);
  }
  return { samples: all.filter((each) => each.at >= NOW - 6 * HOUR), trail };
};
/** The same of one account, by its used share. */
const readings = (
  days: number,
  usedAt: (hours: number) => number,
  resets?: number
) =>
  history(days, (hours) => [
    account(usedAt(hours), resets === undefined ? {} : { resets }),
  ]);
/** What an hourly gateway says, asked `after` hours since the last reading. */
const answer = (
  samples: readonly CapacitySample[],
  trail: readonly TrailPoint[],
  { after = 0, kind = "codex" }: { after?: number; kind?: string } = {}
) =>
  outlookOf({
    freshMs: 2 * HOUR,
    kind,
    now: NOW + after * HOUR,
    samples,
    trail,
  });
const from = (...asked: Parameters<typeof answer>): Outlook | undefined =>
  answer(...asked).outlook;
const outlook = ({ samples, trail }: ReturnType<typeof history>) =>
  from(samples, trail);

test("where every pace uses it up, the accounts run out between the first and the last", () => {
  // 0.5 an hour over the week, 1 over the last day, 2 over the last three hours: 40 left.
  const said = outlook(
    readings(7, (hours) => {
      if (hours >= -3) {
        return 60 + 2 * hours;
      }
      return hours >= -24 ? 54 + (18 / 21) * (hours + 3) : 36 + hours / 24;
    })
  );
  assert.equal(said?.status, "may-run-out");
  assert.deepEqual(said.paces, [3, 24, 168]);
  assert.equal(said.from, at(20));
  assert.equal(said.to, undefined);
  assert.equal(said.minutes, WEEK);
  // A week as busy as the last day: now all three agree.
  const sure = outlook(readings(4, (hours) => 80 + (hours * 80) / 96));
  assert.equal(sure?.status, "runs-out");
  assert.equal(sure.from, at(24));
  assert.equal(sure.to, at(24));
  assert.equal(sure.backAt, at(100));
  assert.equal(sure.backAt, at(100));
});

test("nothing is said of more than three days ahead", () => {
  const said = outlook(readings(7, (hours) => 20 + hours / 24));
  assert.equal(said?.status, "lasts");
  assert.equal(said.from, undefined);
});

test("a pace counts once its readings span half its hours, and one alone is never sure", () => {
  const { samples, trail } = readings(7, (hours) => 90 + hours);
  assert.deepEqual(answer(samples.slice(-1), []), {
    noOutlook: "too-little-read",
  });
  const alone = from(samples.slice(-4), []);
  assert.deepEqual(alone?.paces, [3]);
  assert.equal(alone.status, "may-run-out");
  assert.deepEqual(from(samples, trail.slice(-24))?.paces, [3, 24]);
});

test("nothing is said once nothing is left, or of a kind nobody has", () => {
  const spent = readings(7, () => 100);
  assert.deepEqual(answer(spent.samples, spent.trail), {});
  const { samples, trail } = readings(7, () => 50);
  assert.equal(from(samples, trail, { kind: "claude" }), undefined);
  assert.deepEqual(answer([], trail), { noOutlook: "too-little-read" });
});

test("a renewal gives back all that is used of the account by then", () => {
  // Ten left at one an hour, and the week renews in five hours.
  assert.equal(outlook(readings(2, (hours) => 90 + hours, 5))?.status, "lasts");
  // 60 left at 1.5 an hour: half of that is used until it renews, and 100 last for the other 52.
  assert.equal(
    outlook(readings(2, (hours) => 40 + (hours < -26 ? -39 : 1.5 * hours), 20))
      ?.status,
    "lasts"
  );
});

test("the first reset said is the first one after the last of the times", () => {
  // Two accounts, one of them renewing on the way: 20 left at two an hour, then 100 of the first.
  const said = outlook(
    history(4, (hours) => [
      account(90 + hours, { resets: 5 }),
      account(90 + hours, { index: "b", resets: 90 }),
    ])
  );
  assert.equal(said?.status, "runs-out");
  assert.equal(said.from, said.to);
  assert.equal(said.backAt, at(90));
});

test("a short limit renews each time its hours are over", () => {
  // Ten an hour of a limit of five hours, which is the longest this account has.
  const said = outlook(
    history(4, (hours) => {
      const used = (hours + 4 + 500) % 5;
      return [
        {
          ...account(undefined),
          quota: {
            long: {
              minutes: 300,
              resetsAt: at(hours + 5 - used),
              usedPercent: used * 10,
            },
          },
        },
      ];
    })
  );
  assert.equal(said?.status, "lasts");
  assert.equal(said.minutes, 300);
});

test("a short limit that was not used since it renewed begins with the next use", () => {
  // Ten an hour while it was used, and the last window ended an hour ago.
  const said = outlook(
    history(4, (hours) => {
      const used = Math.min(4, (hours + 1 + 500) % 5);
      const renewed = hours === 0 ? -1 : hours + 5 - ((hours + 1 + 500) % 5);
      return [
        {
          ...account(undefined),
          quota: {
            long: {
              minutes: 300,
              resetsAt: at(renewed),
              usedPercent: hours === 0 ? 40 : used * 10,
            },
          },
        },
      ];
    })
  );
  assert.equal(said?.status, "lasts");
  assert.equal(said.minutes, 300);
});

test("readings older than two intervals are nobody's now", () => {
  const { samples, trail } = readings(7, () => 50);
  const said = from(samples, trail, { after: 1.9 });
  assert.equal(said?.status, "lasts");
  assert.equal(said.validUntil, at(2));
  assert.deepEqual(answer(samples, trail, { after: 2.1 }), {
    noOutlook: "not-read-lately",
  });
});

test("an account that is new brings no pace of the days before it", () => {
  // Nobody was there before it, and it is read since an hour.
  const { samples, trail } = history(7, (hours) =>
    hours < -1 ? [] : [account(40 + 20 * (hours + 1), { index: "new" })]
  );
  assert.equal(from(samples, trail), undefined);
  // Three that are each read every third hour say nothing of what was used between them.
  const turns = history(7, (hours) =>
    ["a", "b", "c"].map((index, turn) =>
      account((hours + 999) % 3 === turn ? 50 : undefined, { index })
    )
  );
  assert.equal(outlook(turns), undefined);
});

test("what an account used that is gone since is for the others to carry", () => {
  // One carried it all, two an hour. It is removed or signed out, and the idle one has 20 left.
  for (const gone of [[], [{ ...account(50), out: true as const }]]) {
    const said = outlook(
      history(7, (hours) => [
        ...(hours < 0
          ? [account(((hours + 200) % 50) * 2, { resets: 50 })]
          : gone),
        account(80, { index: "idle" }),
      ])
    );
    assert.equal(said?.status, "runs-out");
    assert.ok(Math.abs(Date.parse(said.from ?? "") - NOW - 10 * HOUR) < HOUR);
  }
});

test("a time nobody was read counts neither as hours nor as use", () => {
  // One an hour while it was read. Nobody was for most of the last day, and nothing was used then.
  const said = outlook(
    history(5, (hours) => {
      if (hours > -23 && hours < -4) {
        return;
      }
      return [account(hours >= -4 ? 90 + hours : 109 + hours)];
    })
  );
  assert.deepEqual(said?.paces, [3, 168]);
  assert.equal(said.status, "runs-out");
  assert.equal(said.from, at(10));
  assert.equal(said.to, at(10));
});

test("an idle hour and a half of a new gateway does not say that the accounts last", () => {
  const samples = Array.from({ length: 10 }, (_, index) => ({
    accounts: [account(30)],
    at: NOW + ((index - 9) * HOUR) / 6,
  }));
  assert.deepEqual(answer(samples, []), { noOutlook: "too-little-read" });
});

/** An account that runs out in ten hours, with another one beside it. */
const besides = (used: number | undefined) =>
  outlook(
    history(2, (hours) => [account(90 + hours), account(used, { index: "b" })])
  );

test("accounts nobody has read do not make the others last", () => {
  assert.equal(besides(0)?.status, "lasts");
  assert.equal(besides(undefined), undefined);
  // Nothing is left of the one that was read, and nothing was used of late.
  const spent = history(3, () => [
    account(100, { resets: 60 }),
    account(undefined, { index: "b" }),
  ]);
  assert.deepEqual(answer(spent.samples, spent.trail), {
    noOutlook: "accounts-unread",
  });
});

// 40 left at half a point an hour: that is 80 hours, whichever of the two is read.
const turns = (isFirst: (hours: number) => boolean) =>
  outlook(
    history(3, (hours) => {
      const one = account(60 + hours / 2, { index: "a" });
      const other = account(60 + hours / 2, { index: "b" });
      return isFirst(hours)
        ? [one, { ...other, out: true as const }]
        : [{ ...one, out: true as const }, other];
    })
  )?.status;

test("two accounts on one subscription that take turns count its use once", () => {
  assert.equal(
    turns((hours) => hours % 6 !== 0),
    "lasts"
  );
  // Each hour another one: no use is seen from one reading to the next.
  assert.equal(
    turns((hours) => hours % 2 === 0),
    undefined
  );
});

test("what another lab's accounts use is none of these", () => {
  const said = outlook(
    history(7, (hours) => [
      account(50),
      { ...account(((hours + 200) % 50) * 2, { index: "b" }), kind: "claude" },
    ])
  );
  assert.equal(said?.status, "lasts");
});

test("a clock that is wrong for a moment costs an hour, not the days before", () => {
  const { trail } = readings(8, () => 50);
  assert.equal(trail.length, 169);
  for (const wrong of [-8760, 8760]) {
    const during = trailWith(trail, {
      accounts: [account(50)],
      at: NOW + wrong * HOUR,
    });
    const after = trailWith(during, {
      accounts: [account(50)],
      at: NOW + HOUR,
    });
    assert.equal(after.length, 169);
    assert.ok(after.every((point) => Math.abs(point.at - NOW) < 169 * HOUR));
    assert.equal(after.at(-1)?.at, NOW + HOUR);
  }
});

// A figure of days ago is no account's now: neither the outlook nor the notice may take it for one.
test("an account last read days ago at its limit is unknown, not used up", () => {
  const old: CapacitySample = {
    accounts: [
      { ...account(undefined), quota: { long: { usedPercent: 100 } } },
    ],
    at: NOW - 120 * HOUR,
  };
  const trail = trailWith([], old);
  assert.equal(trail.length, 1);
  const samples = [-6, -3, 0].map((hours) => ({
    accounts: [account(undefined)],
    at: NOW + hours * HOUR,
  }));
  const quota = quotaRunway(samples, "codex", "long", NOW, 168);
  assert.ok(quota !== undefined);
  assert.equal(quota.known[0]?.used, undefined);
  assert.equal(dryWithin(quota.runway, 6, NOW), undefined);
  assert.deepEqual(answer(samples, trail), { noOutlook: "accounts-unread" });
  // Beside one that was read it counts as whole, and is said to be unread.
  const beside = [-3, -2, -1, 0].map((hours) => ({
    accounts: [account(undefined), account(60 + 6 * hours, { index: "b" })],
    at: NOW + hours * HOUR,
  }));
  const said = from(beside, trail);
  assert.equal(said?.unread, 1);
  assert.equal(said.from, at(140 / 6));
});

test("a five-hour limit an account had days ago does not come back", () => {
  const withSession = {
    ...account(10),
    quota: {
      ...account(10).quota,
      session: { minutes: 300, resetsAt: at(-46), usedPercent: 50 },
    },
  };
  const trail = trailWith([], {
    accounts: [withSession],
    at: NOW - 48 * HOUR,
  });
  const samples = [-3, 0].map((hours) => ({
    accounts: [account(20)],
    at: NOW + hours * HOUR,
  }));
  assert.doesNotMatch(JSON.stringify(trail), /session|300/u);
  assert.equal(quotaRunway(samples, "codex", "session", NOW, 1), undefined);
});

test("the trail keeps one reading an hour for seven days, and nobody who is out", () => {
  let trail: readonly TrailPoint[] = [];
  for (let minutes = -9 * 24 * 60; minutes <= 0; minutes += 10) {
    trail = trailWith(trail, {
      accounts: [
        account(50),
        { ...account(60, { index: "b" }), out: true },
        account(undefined, { index: "c" }),
      ],
      at: NOW + minutes * 60_000,
    });
  }
  assert.equal(trail.length, 169);
  assert.equal(trail[0]?.at, NOW - 168 * HOUR);
  assert.deepEqual(
    trail.at(-1)?.accounts.map(({ index }) => index),
    ["a"]
  );
  const unread = { accounts: [account(undefined)], at: NOW + 2 * HOUR };
  assert.equal(trailWith(trail, unread), trail);
});
