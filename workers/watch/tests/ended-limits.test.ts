// A limit ends between the provider's answer and the capture, so the capture has
// no balance of that account. That is no fault of the readings. Every pool here
// goes through the real capture, and people get what the monitor would send.
import assert from "node:assert/strict";

import { afterAll, test } from "vitest";

import { alerts } from "../src/alarms.ts";
import { monitorReadings } from "../src/monitor-readings.ts";
import { pageStatus } from "../src/page-status.ts";
import type { Reading } from "../src/readings.ts";
import { forecast } from "../src/runway.ts";
import { capturedPool } from "./booked-pools.ts";
import type { BookedPool } from "./booked-pools.ts";
import { minute, start } from "./claude-data.ts";
import { sentMessages } from "./sent-messages.ts";
import { startPostgres } from "./support/pglite.ts";

const template = await startPostgres();
afterAll(async () => {
  await template.close();
});

const second = 1000;
const hour = 60 * minute;
// The first five hours of every account end two hours after the first minute.
const end = start + 2 * hour;
const pool: BookedPool = {
  accounts: 4,
  // The answer in the capture at 12:01:01 is from 12:00:25.
  ages: [36 * second, 36 * second],
  booked: 100,
  busy: 0.5,
  load: () => 0.5,
  models: 3,
  provider: "claude",
  real: 20,
  running: 1,
  sessionEnds: end - start,
  weekEnds: 72 * hour,
  weeks: 1,
};
const codex = { ...pool, provider: "codex" } as const;
const both = ["claude", "codex"] as const;

const recorded = async (changes: Partial<BookedPool>, minutes = 130) =>
  await capturedPool({ ...pool, ...changes }, minutes);
const messagesOf = async (rows: Awaited<ReturnType<typeof capturedPool>>) => {
  const postgres = await template.clone();
  const sent = await sentMessages(postgres, rows);
  await postgres.close();
  return sent;
};

const unreadIn = (row: Reading) =>
  new Set(
    row.routes.flatMap((r) => (r.unavailable === true ? [r.account] : []))
  );

/** Nobody hears anything, although some captures really lack a balance. Only
 * those can be without a forecast. */
const assertQuiet = async (rows: Awaited<ReturnType<typeof capturedPool>>) => {
  const missing = rows.filter((row) => unreadIn(row).size > 0).length;
  assert.ok(missing > 0);
  const { messages, states } = await messagesOf(rows);
  assert.deepEqual(messages, []);
  assert.ok(!states.includes("stale"));
  const known = states.filter((state) => state === "healthy").length;
  assert.ok(known >= states.length - missing, `${known} of ${states.length}`);
};

// How many minutes after the end of the limits a message came.
const minutesAfter = (at: number | undefined) =>
  at === undefined
    ? undefined
    : Math.floor((at * hour - (end - start)) / minute);

// An answer is up to 45 seconds old when the probe takes it, 71 at a capture on
// time and 97 at the latest one.
const ages = [
  [1, 3],
  [26, 58],
  [45, 71],
  [71, 97],
  [97, 97],
] as const;
const days = both.flatMap((provider) =>
  ages.map(
    ([least, most]) =>
      [
        `${provider}, answers ${least} to ${most} s old`,
        provider,
        [least * second, most * second],
      ] as const
  )
);

test.each(days)(
  "limits that end as planned give no message: %s",
  async (_, provider, answered) => {
    await assertQuiet(
      await recorded(
        {
          ages: answered,
          provider,
          // At second 0, 17, 34 and 51 of a minute.
          sessionEndsLater: (account) => account * (7 * minute + 17 * second),
        },
        150
      )
    );
  }
);

test.each(both)(
  "the limits of a whole pool that end in one minute give no message: %s",
  async (provider) => {
    const rows = await recorded({ provider });
    assert.ok(rows.some((row) => unreadIn(row).size === 4));
    await assertQuiet(rows);
  }
);

test.each(both)(
  "the limit of the only account gives no message: %s",
  async (provider) => {
    await assertQuiet(await recorded({ accounts: 1, provider }));
  }
);

test("a week that ends gives no message", async () => {
  await assertQuiet(
    await recorded({ ...codex, weekEnds: end - start, weekOnly: true })
  );
});

const withheld = {
  "a renewal under way": (at: number, account: number) =>
    account === 0 && at > end - 2 * minute && at < end + 2 * minute,
  "a writer that said nothing for two minutes": (at: number) =>
    at > end - 2 * minute && at < end,
};
test.each(Object.entries(withheld))(
  "a limit that ends beside %s gives no message",
  async (_, renewing) => {
    const { messages } = await messagesOf(
      await recorded({ ...codex, renewing })
    );
    assert.deepEqual(messages, []);
  }
);

// The limits of fourteen accounts end one after another, a minute apart.
const inTurn: Partial<BookedPool> = {
  ...codex,
  accounts: 14,
  // After the answer at second 25 and before the next capture.
  sessionEnds: end - start + 40 * second,
  sessionEndsLater: (account) => account * minute,
};

test("limits that end minute after minute give no message", async () => {
  const rows = await recorded(inTurn, 140);
  // One after another, each for one capture.
  assert.deepEqual(
    rows.map((row) => unreadIn(row).size).filter((missing) => missing > 0),
    Array.from({ length: 14 }, () => 1)
  );
  await assertQuiet(rows);
});

const alarm = /^CRITICAL · (?:claude|codex) · opened\./u;

// The answer in the capture after minute 1 is from second 25 of minute 0.
test.each([
  ["the first", 0, 40 * second, 2],
  ["the last", 13, 3 * minute, 4],
] as const)(
  "an unread account is told while the limits of others end: %s",
  async (_, account, from, when) => {
    const { messages } = await messagesOf(
      await recorded(
        {
          ...inTurn,
          failing: (at, index) => index === account && at >= end + from,
        },
        140
      )
    );
    assert.equal(messages.length, 1);
    assert.match(messages[0]?.text ?? "", alarm);
    assert.equal(minutesAfter(messages[0]?.at), when);
  }
);

const outages = {
  "one account in the middle of its limit": [
    { failing: (at, account) => account === 0 && at >= end - 30 * minute },
    -29,
  ],
  "the only account in the middle of its limit": [
    { accounts: 1, failing: (at) => at >= end - 30 * minute },
    -29,
  ],
  "the whole provider in the middle of its limits": [
    { failing: (at) => at >= end - 30 * minute },
    -29,
  ],
  // Its last balance is under two minutes old in the first of these checks.
  "the only account of Claude in the middle of its limit": [
    {
      accounts: 1,
      failing: (at) => at >= end - 30 * minute,
      provider: "claude",
    },
    -28,
  ],
  "one account as its limit ends": [
    { failing: (at, account) => account === 0 && at >= end },
    1,
  ],
  "the only account as its limit ends": [
    { accounts: 1, failing: (at) => at >= end },
    1,
  ],
  "the whole provider as its limits end": [{ failing: (at) => at >= end }, 1],
  "the only account of Claude as its limit ends": [
    { accounts: 1, failing: (at) => at >= end, provider: "claude" },
    1,
  ],
  "one account just before its limit ends": [
    { failing: (at, account) => account === 0 && at >= end - 40 * second },
    1,
  ],
  // Two minutes after the first capture without a balance, and no later.
  "one account a minute and a half before its limit ends": [
    { failing: (at, account) => account === 0 && at >= end - 95 * second },
    1,
  ],
  "one account two minutes and a half before its limit ends": [
    { failing: (at, account) => account === 0 && at >= end - 155 * second },
    -2,
  ],
} satisfies Record<string, readonly [Partial<BookedPool>, number]>;
test.each(Object.entries<readonly [Partial<BookedPool>, number]>(outages))(
  "people hear of an account that can't be read: %s",
  async (_, [fault, when]) => {
    const { messages } = await messagesOf(
      await recorded({ ...codex, ...fault })
    );
    const [first] = messages;
    assert.match(first?.text ?? "", alarm);
    assert.equal(messages.length, 1);
    assert.equal(minutesAfter(first?.at), when);
  }
);

/** What the monitor makes of the first capture after the end, which lacks a
 * balance. */
const firstMissing = async (changes: Partial<BookedPool>) => {
  const until = await recorded(changes, 122);
  const row = until.at(-1);
  assert.ok(row);
  assert.equal(row.at, end + second);
  assert.ok(unreadIn(row).size > 0);
  const latest = monitorReadings(until.slice(-62), row.at + 14 * second);
  const evidence = {
    annualLimit: null,
    breaches: new Set<string>(),
    failures: null,
    missing: false,
    projection: { asOf: null, enrolled: null, stages: [] },
    status: latest.status,
  };
  return {
    between: latest.between,
    kinds: alerts(evidence).map(({ kind }) => kind),
    row,
    shown: latest.status.providers[0],
    unconfirmed: latest.unconfirmed,
    until,
  };
};

test("a capture without a balance shows no figure, and gets stale like any answer", async () => {
  const { between, kinds, row, shown, until } = await firstMissing(codex);
  assert.deepEqual(kinds, []);
  assert.ok(between.has("codex"));
  assert.deepEqual(shown, {
    deficit: null,
    exhaustionAt: null,
    healthy: 0,
    nextResetAt: null,
    paid: 4,
    provider: "codex",
    state: "learning",
    unit: null,
  });
  const late = Math.min(...row.routes.map((r) => r.observedAt)) + 2 * minute;
  assert.equal(forecast("codex", until, late - 1).state, "learning");
  assert.equal(forecast("codex", until, late).state, "stale");
  // Without an earlier balance nothing explains it.
  const now = row.at + 14 * second;
  assert.equal(forecast("codex", [row], now).state, "stale");
});

// Only the limit of the first account ends. The others go on for hours.
const firstAlone = {
  sessionEndsLater: (account: number) => (account === 0 ? 0 : 3 * hour),
};
// How many of the others are empty by then.
const loads = [0, 2, 3].flatMap((empty) =>
  both.map(
    (provider) => [`${provider}, ${empty} of 3 empty`, provider, empty] as const
  )
);
test.each(loads)(
  "the account that carried the work is never taken for empty: %s",
  async (_, provider, empty) => {
    const { kinds, shown } = await firstMissing({
      ...firstAlone,
      load: (_at, account) => (account === 0 ? 0.5 : 0),
      provider,
      weekUsed: (account) => (account > 0 && account <= empty ? 10_000 : 0),
    });
    assert.deepEqual(kinds, []);
    assert.equal(shown?.state, provider === "claude" ? "healthy" : "learning");
  }
);

const full = {
  "every week is empty": { weekUsed: () => 10_000 },
  "all streams are in use": { running: 8 },
  "the others are signed out and its streams are in use": {
    running: 8,
    signedOut: (_at, account) => account > 0,
  },
} satisfies Record<string, Partial<BookedPool>>;
test.each(
  Object.entries<Partial<BookedPool>>(full).flatMap(([name, change]) =>
    both.map(
      (provider) => [`${name}, ${provider}`, { ...change, provider }] as const
    )
  )
)("a limit that ends hides no real shortage: %s", async (_, change) => {
  const { kinds, shown } = await firstMissing({ ...firstAlone, ...change });
  assert.equal(shown?.state, "exhausted");
  assert.deepEqual(kinds, ["capacity"]);
});

test("another limit that ends before the check is not taken for empty", async () => {
  // Both use up their five hours early, and every stream is in use. The second
  // account's end seven seconds after the capture.
  const { kinds, shown } = await firstMissing({
    ...codex,
    accounts: 2,
    busy: 4,
    load: () => 4,
    real: 100,
    running: 8,
    sessionEndsLater: (account) => account * 8 * second,
  });
  assert.equal(shown?.state, "learning");
  assert.deepEqual(kinds, []);
});

test("a week that ended a minute before the five hours is not taken for empty", async () => {
  const { kinds, shown } = await firstMissing({
    ...codex,
    accounts: 1,
    weekEnds: end - start - 70 * second,
    weekUsed: () => 10_000,
  });
  assert.equal(shown?.state, "learning");
  assert.deepEqual(kinds, []);
});

test("full streams do not end the excuse of a renewal beside a limit that ended", async () => {
  const { row, unconfirmed } = await firstMissing({
    ...codex,
    accounts: 2,
    renewing: (at, account) => account === 0 && at > end - 5 * minute,
    running: 8,
  });
  assert.equal(unreadIn(row).size, 2);
  assert.ok(unconfirmed.has("codex"));
});

test("a late capture gives an unread account no more time", async () => {
  const { until } = await firstMissing({
    ...codex,
    accounts: 1,
    failing: (at) => at >= end - 95 * second,
  });
  // The first capture without a balance was a minute before the end.
  const at = (time: number) => forecast("codex", until, end + time).state;
  assert.equal(at(15 * second), "learning");
  assert.equal(at(75 * second), "stale");
});

test.each(both)(
  "an open capacity alarm waits for three answers after the refill: %s",
  async (provider) => {
    const { messages } = await messagesOf(
      await recorded({
        // Two accounts have no week left. The others use up their five hours
        // within the first one.
        busy: 4,
        load: (time) => (time < start + hour ? 4 : 0),
        provider,
        real: 60,
        weekUsed: (account) => (account < 2 ? 10_000 : 0),
      })
    );
    assert.deepEqual(
      messages.map(({ text }) => text.split(" ")[0]),
      ["CRITICAL", "RECOVERED"]
    );
    assert.equal(minutesAfter(messages[1]?.at), 3);
  }
);

test("the Health page counts an account between two periods as before", async () => {
  // Answers this old leave two captures without a balance.
  const rows = await recorded(
    { ...codex, ages: [97 * second, 97 * second] },
    124
  );
  const missing = rows.filter((row) => unreadIn(row).size > 0);
  assert.equal(missing.length, 2);
  for (const { at } of missing) {
    for (const later of [14 * second, 59 * second]) {
      const [shown] = pageStatus({
        history: rows.filter((row) => row.at <= at && row.at > at - 3 * minute),
        incidents: [],
        now: at + later,
      }).providers;
      assert.equal(shown?.healthy, 4);
      assert.equal(shown.paid, 4);
    }
  }
});
