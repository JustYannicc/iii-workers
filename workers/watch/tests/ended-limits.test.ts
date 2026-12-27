// A limit ends between the provider's answer and the capture, so the capture has
// no balance of that account. That is no fault of the readings. Every pool here
// goes through the real capture, and people get what the monitor would send.
import assert from "node:assert/strict";

import { afterAll, test } from "vitest";

import { alerts, pausedRecoveries } from "../src/alarms.ts";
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
const pool: BookedPool = {
  accounts: 4,
  booked: 100,
  busy: 0.5,
  load: () => 0.5,
  models: 3,
  provider: "claude",
  real: 20,
  running: 1,
  weekEnds: 72 * hour,
  weeks: 1,
};
// Every five hours of these Codex accounts end five hours after the first minute.
const codex = { ...pool, provider: "codex" } as const;
const end = start + 5 * hour;

const messagesOf = async (rows: Awaited<ReturnType<typeof capturedPool>>) => {
  const postgres = await template.clone();
  const sent = await sentMessages(postgres, rows);
  await postgres.close();
  return sent;
};
const day = async (changes: Partial<BookedPool>, hours = 5.2) =>
  await messagesOf(await capturedPool({ ...pool, ...changes }, hours * 60));

const unreadIn = (row: Reading) =>
  new Set(
    row.routes.flatMap((r) => (r.unavailable === true ? [r.account] : []))
  );

// How long after the end of the limits the first message came.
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
const days = (["claude", "codex"] as const).flatMap((provider) =>
  ages.map(
    ([least, most]) =>
      [
        `${provider}, answers ${least} to ${most} s old`,
        provider,
        least,
        most,
      ] as const
  )
);

test.each(days)(
  "limits that end as planned give no message: %s",
  async (_, provider, least, most) => {
    const rows = await capturedPool(
      {
        ...pool,
        ages: [least * second, most * second],
        provider,
        // Many start in the same minute, so many end in the same one.
        sessionEnds: 0,
      },
      5.2 * 60
    );
    // Nothing is shown unless some minutes really lack an account.
    assert.ok(rows.some((row) => unreadIn(row).size > 0));
    const { messages, states } = await messagesOf(rows);
    assert.deepEqual(
      messages.map(({ text }) => text),
      []
    );
    assert.ok(!states.includes("stale"));
  }
);

test.each(["claude", "codex"] as const)(
  "the limits of a whole pool that end in one minute give no message: %s",
  async (provider) => {
    const rows = await capturedPool(
      // Everybody starts in the first minute.
      { ...pool, busy: 2, load: () => 2, provider, real: 5 },
      5.2 * 60
    );
    assert.ok(rows.some((row) => unreadIn(row).size > 1));
    const { messages } = await messagesOf(rows);
    assert.deepEqual(messages, []);
  }
);

test.each(["claude", "codex"] as const)(
  "the limit of the only account gives no message: %s",
  async (provider) => {
    const { messages } = await day({ accounts: 1, provider });
    assert.deepEqual(messages, []);
  }
);

test("a week that ends gives no message", async () => {
  const { messages } = await day({
    ...codex,
    weekEnds: 3 * hour,
    weekOnly: true,
  });
  assert.deepEqual(messages, []);
});

test("a renewal in the minute another limit ends gives no message", async () => {
  const { messages } = await day({
    ...codex,
    renewing: (at, account) =>
      account === 0 && at > end - 2 * minute && at < end + 2 * minute,
  });
  assert.deepEqual(messages, []);
});

// The limits of fourteen accounts end one after another, a minute apart.
const inTurn: Partial<BookedPool> = {
  ...codex,
  accounts: 14,
  sessionEnds: 20 * second,
  sessionEndsLater: (account) => account * minute,
};

test("limits that end minute after minute give no message", async () => {
  const { messages } = await day(inTurn, 5.5);
  assert.deepEqual(messages, []);
});

const alarm = /^CRITICAL · (?:claude|codex) · opened\./u;

// Its own limit ends in the first of these minutes, or not before the last.
test.each([
  ["the first", 0, 20 * second, 2],
  ["the last", 13, 3 * minute, 3],
] as const)(
  "an unread account is told while the limits of others end: %s",
  async (_, account, from, when) => {
    const { messages } = await day(
      {
        ...inTurn,
        failing: (at, index) => index === account && at >= end + from,
      },
      5.5
    );
    assert.equal(messages.length, 1);
    assert.match(messages[0]?.text ?? "", alarm);
    assert.equal(minutesAfter(messages[0]?.at), when);
  }
);

const outages = {
  "one account in the middle of its limit": [
    { failing: (at, account) => account === 0 && at >= end - hour },
    -60,
  ],
  "the only account in the middle of its limit": [
    { accounts: 1, failing: (at) => at >= end - hour },
    -60,
  ],
  "the whole provider in the middle of its limits": [
    { failing: (at) => at >= end - hour },
    -60,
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
  "the only account of Claude in the middle of its limit": [
    { accounts: 1, failing: (at) => at >= end - hour, provider: "claude" },
    -59,
  ],
  "one account just before its limit ends": [
    { failing: (at, account) => account === 0 && at >= end - 40 * second },
    1,
  ],
} satisfies Record<string, readonly [Partial<BookedPool>, number]>;
test.each(Object.entries<readonly [Partial<BookedPool>, number]>(outages))(
  "people hear of an account that can't be read: %s",
  async (_, [fault, when]) => {
    const { messages } = await day({ ...codex, ...fault });
    const [first] = messages;
    assert.match(first?.text ?? "", alarm);
    assert.equal(messages.length, 1);
    assert.equal(minutesAfter(first?.at), when);
  }
);

const checked = (
  rows: Parameters<typeof monitorReadings>[0],
  now: number,
  provider = "codex"
) => {
  const latest = monitorReadings(rows, now);
  const evidence = {
    annualLimit: null,
    breaches: new Set<string>(),
    failures: null,
    missing: false,
    projection: { asOf: null, enrolled: null, stages: [] },
    status: latest.status,
  };
  return {
    kinds: alerts(evidence).map(({ kind }) => kind),
    paused: pausedRecoveries(evidence).get(provider),
    row: latest.status.providers[0],
  };
};

test("the minute without a balance shows no figure, and gets stale like any answer", async () => {
  const rows = await capturedPool({ ...pool, ...codex }, 5 * 60 + 2);
  const at = rows.findIndex((row) => unreadIn(row).size > 0);
  const row = rows[at];
  assert.ok(row);
  const until = rows.slice(0, at + 1);
  const answered = Math.min(...row.routes.map((r) => r.observedAt));
  const now = checked(until, row.at + 14 * second);
  assert.deepEqual(now.kinds, []);
  assert.equal(now.paused?.has("capacity"), true);
  assert.deepEqual(now.row, {
    deficit: null,
    exhaustionAt: null,
    healthy: 0,
    nextResetAt: null,
    paid: 4,
    provider: "codex",
    state: "learning",
    unit: null,
  });
  const late = answered + 2 * minute;
  assert.equal(forecast("codex", until, late - 1).state, "learning");
  assert.equal(forecast("codex", until, late).state, "stale");
});

test("an account without an earlier balance is unread, whatever its date", async () => {
  const rows = await capturedPool({ ...pool, ...codex }, 5 * 60 + 2);
  const row = rows.find((r) => unreadIn(r).size > 0);
  assert.ok(row);
  assert.equal(forecast("codex", [row], row.at + 14 * second).state, "stale");
});

// How many of the others are empty when the limit of the first one ends.
const loads = [0, 2, 3].flatMap((empty) =>
  (["claude", "codex"] as const).map(
    (provider) => [`${provider}, ${empty} of 3 empty`, provider, empty] as const
  )
);
test.each(loads)(
  "the account that carried the work is never taken for empty: %s",
  async (_, provider, empty) => {
    const rows = await capturedPool(
      {
        ...pool,
        // Only the first one works, and it starts its five hours at once.
        busy: 2,
        load: (_at, account) => (account === 0 ? 2 : 0),
        provider,
        real: 5,
        sessionEndsLater: (account) => (account === 0 ? 0 : 2 * hour),
        weekUsed: (account) => (account > 0 && account <= empty ? 10_000 : 0),
      },
      5.2 * 60
    );
    const at = rows.findIndex((row) => unreadIn(row).size > 0);
    const row = rows[at];
    assert.ok(row);
    const now = checked(
      rows.slice(Math.max(0, at - 62), at + 1),
      row.at + 14 * second,
      provider
    );
    assert.deepEqual(now.kinds, []);
    assert.notEqual(now.row?.state, "exhausted");
    const { messages } = await messagesOf(rows);
    assert.deepEqual(messages, []);
  }
);

test.each(["claude", "codex"] as const)(
  "an open capacity alarm waits for the answer after the refill: %s",
  async (provider) => {
    const rows = await capturedPool(
      {
        ...pool,
        // Two of the accounts have no week left. The others use up five hours.
        busy: 4,
        load: (time) => (time < start + 4 * hour ? 4 : 0),
        provider,
        weekUsed: (account) => (account < 2 ? 10_000 : 0),
      },
      6 * 60
    );
    const { messages } = await messagesOf(rows);
    const back = messages.findIndex(({ text }) => text.startsWith("RECOVERED"));
    assert.ok(back > 0, messages.map(({ text }) => text).join("\n"));
    const opened = messages.slice(0, back);
    assert.ok(opened.some(({ text }) => text.startsWith("CRITICAL")));
    // Three captures with a balance of every account come first.
    const told = start + (messages[back]?.at ?? 0) * hour;
    const seen = rows.filter((row) => row.at <= told).slice(-3);
    assert.deepEqual(
      seen.map((row) => unreadIn(row).size),
      [0, 0, 0]
    );
    assert.ok(!messages.some(({ text }) => text.includes("readings")));
  }
);

test("the Health page counts an account between two periods as before", async () => {
  // Answers this old leave two captures without a balance.
  const rows = await capturedPool(
    { ...pool, ...codex, ages: [97 * second, 97 * second] },
    5 * 60 + 4
  );
  const missing = rows.filter((row) => unreadIn(row).size > 0);
  assert.equal(missing.length, 2);
  for (const { at } of missing) {
    const shown = pageStatus({
      history: rows.filter((row) => row.at <= at && row.at > at - 4 * minute),
      incidents: [],
      now: at + 14 * second,
    });
    assert.equal(shown.providers[0]?.healthy, 4);
    assert.equal(shown.providers[0].paid, 4);
  }
});
