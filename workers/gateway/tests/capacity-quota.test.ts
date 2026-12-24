import assert from "node:assert/strict";

import { test } from "vitest";

import { dryWords } from "../src/capacity-notice.ts";
import { needsPerson, quotaOf, quotaRunway } from "../src/capacity-quota.ts";
import type { CapacitySample, SampledAccount } from "../src/capacity.ts";
import type { Account } from "../src/contracts.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-15T12:00:00.000Z");
const at = (hours: number) => new Date(NOW + hours * HOUR).toISOString();

const reading = (
  windows: (typeof Account.Type)["limits"]["windows"],
  retryAt?: string
): typeof Account.Type => ({
  available: retryAt === undefined,
  cooldowns:
    retryAt === undefined
      ? []
      : [
          {
            reason: "credential_quota",
            remainingSeconds: 60,
            retryAt,
            scope: "credential",
          },
        ],
  enabled: true,
  index: "a",
  kind: "claude",
  label: "claude-a",
  limits: { signals: {}, status: "ok", windows },
  modelLimits: {},
  status: "active",
});

test("an account the vendor holds back has nothing left of the limit that ends with the hold", () => {
  const windows = [
    { name: "5h", resetsAt: at(3), usedPercent: 97 },
    { name: "7d", resetsAt: at(48), usedPercent: 40 },
  ];
  assert.deepEqual(quotaOf(reading(windows), NOW), {
    long: { minutes: 10_080, resetsAt: at(48), usedPercent: 40 },
    session: { minutes: 300, resetsAt: at(3), usedPercent: 97 },
  });
  assert.deepEqual(quotaOf(reading(windows, at(3)), NOW).session, {
    minutes: 300,
    resetsAt: at(3),
    usedPercent: 100,
  });
  const long = quotaOf(reading(windows, at(48)), NOW);
  assert.equal(long.long?.usedPercent, 100);
  assert.equal(long.session?.usedPercent, 97);
  // A hold that is over says nothing any more.
  assert.equal(quotaOf(reading(windows, at(-1)), NOW).session?.usedPercent, 97);
});

test("who needs a person is out, whatever was last read, and an error that passes is not", () => {
  const paused = (reason: string, retryAt = at(0.02)) => ({
    ...reading([]),
    available: false,
    cooldowns: [
      { reason, remainingSeconds: 60, retryAt, scope: "model" as const },
    ],
    nextRetryAt: retryAt,
  });
  assert.equal(needsPerson(reading([])), false);
  assert.equal(needsPerson({ ...reading([]), enabled: false }), true);
  // Signed out for good: the proxy names no time it tries again.
  assert.equal(needsPerson({ ...reading([]), available: false }), true);
  for (const reason of ["unauthorized", "invalid_grant", "payment_required"]) {
    assert.equal(needsPerson(paused(reason)), true, reason);
  }
  for (const reason of ["transient_error", "transient_rate_limit", "quota"]) {
    assert.equal(needsPerson(paused(reason)), false, reason);
  }
  assert.equal(needsPerson(reading([], at(3))), false);
});

const FIVE = { name: "5h", resetsAt: at(1), usedPercent: 60 };
const WEEK = { name: "7d", resetsAt: at(2.5), usedPercent: 90 };
const LATE = { name: "7d", resetsAt: at(48), usedPercent: 40 };

test.each([
  [
    "the week, by its reset, though it ends within five hours",
    [FIVE, WEEK],
    2.5,
    [100, 60],
  ],
  ["none: the proxy's own pause", [FIVE, LATE], 0.4, [40, 60]],
  ["five hours, where the week ends later", [LATE], 3, [40, 100]],
  ["the week, where it is longer than five hours", [FIVE, LATE], 20, [100, 60]],
  ["the longest, where nothing was read", [], 3, [100, undefined]],
  [
    "the week again, after the one that was spent renewed",
    [{ ...LATE, resetsAt: at(-1), usedPercent: 100 }],
    100,
    [100, undefined],
  ],
] as const)("a hold is of %s", (_, windows, hours, [long, session]) => {
  const quota = quotaOf(reading(windows, at(hours)), NOW);
  assert.deepEqual(
    [quota.long?.usedPercent, quota.session?.usedPercent],
    [long, session]
  );
  const spent = Object.values(quota).find(
    ({ usedPercent }) => usedPercent === 100
  );
  assert.equal(spent?.resetsAt, spent === undefined ? undefined : at(hours));
});

test("of several holds the last counts, and none of one model alone", () => {
  const held = (scope: "credential" | "model", hours: number) => ({
    reason: "credential_quota",
    remainingSeconds: 60,
    retryAt: at(hours),
    scope,
  });
  const quota = quotaOf(
    {
      ...reading([FIVE, LATE], at(1)),
      cooldowns: [
        held("credential", 1),
        held("credential", 48),
        held("model", 90),
      ],
    },
    NOW
  );
  assert.deepEqual(quota.long, {
    minutes: 10_080,
    resetsAt: at(48),
    usedPercent: 100,
  });
  assert.equal(quota.session?.usedPercent, 60);
});

const window = (name: string, windowMinutes: number, usedPercent: number) => ({
  name,
  resetsAt: at(windowMinutes / 60),
  usedPercent,
  windowMinutes,
});

test("Codex's limits of one model are not the account's", () => {
  const codex = {
    ...reading([
      window("bengalfox-primary", 300, 0),
      window("bengalfox-secondary", 10_080, 0),
      window("primary", 300, 30),
      window("secondary", 10_080, 100),
    ]),
    kind: "codex",
  };
  const quota = quotaOf(codex, NOW);
  assert.equal(quota.long?.usedPercent, 100);
  assert.equal(quota.session?.usedPercent, 30);
});

type Quota = NonNullable<SampledAccount["quota"]>;

const sample = (
  hours: number,
  ...quotas: readonly (Quota | undefined)[]
): CapacitySample => ({
  accounts: quotas.map((quota, index) => ({
    available: true,
    index: String(index),
    kind: "claude",
    label: `claude-${index}`,
    ...(quota !== undefined && { quota }),
  })),
  at: NOW + hours * HOUR,
});

const weekOf = (usedPercent: number, resets = 48) => ({
  minutes: 10_080,
  resetsAt: at(resets),
  usedPercent,
});

const fiveOf = (usedPercent: number, resets = 4) => ({
  minutes: 300,
  resetsAt: at(resets),
  usedPercent,
});

const paceOf = (
  samples: readonly CapacitySample[],
  limit: "long" | "session"
) => quotaRunway(samples, "claude", limit, NOW, 3)?.runway.pacePercentPerHour;

test("the pace: neither samples from before a figure was kept, nor a renewal, hide the use", () => {
  assert.equal(
    paceOf(
      [
        sample(-3, undefined),
        sample(-1, { long: weekOf(20) }),
        sample(0, { long: weekOf(50) }),
      ],
      "long"
    ),
    30
  );
  // 60 points in the hour before its five hours renewed, a minute ago.
  assert.equal(
    paceOf(
      [
        sample(-1, { long: weekOf(20), session: fiveOf(30, -0.02) }),
        sample(-0.1, { long: weekOf(20), session: fiveOf(90, -0.02) }),
        sample(0, { long: weekOf(20), session: fiveOf(0, 5) }),
      ],
      "session"
    ),
    60
  );
});

test("an answer without the five hours is one that left them out, where an earlier one had them", () => {
  const before = sample(-1, { long: weekOf(20), session: fiveOf(40) });
  const known = quotaRunway(
    [before, sample(0, { long: weekOf(20) })],
    "claude",
    "session",
    NOW,
    1
  )?.known;
  assert.deepEqual(known, [
    { index: "0", minutes: 300, resetsAt: at(4), used: 40 },
  ]);
  assert.equal(
    quotaRunway([sample(0, { long: weekOf(20) })], "claude", "session", NOW, 1),
    undefined
  );
});

test("a forecast names the first reset after its end, and none that it counted", () => {
  const body = (...later: readonly Quota[]) => {
    const quota = quotaRunway(
      [
        sample(-1, { long: weekOf(30, 2) }, { long: weekOf(35) }, ...later),
        sample(0, { long: weekOf(60, 2) }, { long: weekOf(65) }, ...later),
      ],
      "claude",
      "long",
      NOW,
      3
    );
    assert.ok(quota?.runway.dryAt !== undefined);
    return dryWords({
      dry: { at: Date.parse(quota.runway.dryAt), usedUp: false },
      limit: "weekly limit",
      now: NOW,
      runway: quota.runway,
      timeZone: "UTC",
    }).body;
  };
  // 60 points an hour and 75 left, and 60 that come back at 14:00, too late to matter.
  assert.match(body(), /out around 13:15 .* First reset 14:00\./u);
  // A third account's 60 last until 14:00 is past: what came back then is counted.
  assert.match(
    body({ long: weekOf(40) }),
    /^All 3 accounts run out around 15:15 .* First reset 17\.12\.2026, 12:00\./u
  );
});

test("a hold stays the limit's that it was said to be of, whatever is read later", () => {
  // The proxy started again and kept the hold alone.
  const five = quotaOf(reading([FIVE, LATE], at(1)), NOW);
  assert.equal(five.session?.usedPercent, 100);
  assert.deepEqual(quotaOf(reading([], at(1)), NOW + 0.8 * HOUR, five), {
    session: { minutes: 300, resetsAt: at(1), usedPercent: 100 },
  });
  // Seven hours, of the week whose own reset has passed; three of them later it is still the week's.
  const past = [{ ...LATE, resetsAt: at(-1) }];
  const week = quotaOf(reading(past, at(7)), NOW);
  assert.equal(week.long?.resetsAt, at(7));
  const later = quotaOf(reading(past, at(7)), NOW + 3 * HOUR, week);
  assert.equal(later.long?.usedPercent, 100);
  assert.equal(later.session, undefined);
});
