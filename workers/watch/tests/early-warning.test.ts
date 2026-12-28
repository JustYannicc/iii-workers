// Made-up days with several models on every account, through the real capture.
// People hear of a shortage before it comes, when it is there and when it is
// over, and of nothing else.
import assert from "node:assert/strict";

import { afterAll, test } from "vitest";

import type { Signal } from "../src/incidents.ts";
import { capturedPool } from "./booked-pools.ts";
import type { BookedPool } from "./booked-pools.ts";
import { minute, start } from "./claude-data.ts";
import { sentMessages } from "./sent-messages.ts";
import { startPostgres } from "./support/pglite.ts";

const template = await startPostgres();
afterAll(async () => {
  await template.close();
});

const hour = 60 * minute;
const clock = (at: number) => (at - start) / hour;

// Each request takes 0.4 % of five hours and 0.05 % of a week, and books 1 %.
const pool: BookedPool = {
  accounts: 4,
  booked: 100,
  busy: 0.5,
  models: 3,
  provider: "claude",
  real: 40,
  running: 1,
  weekEnds: 72 * hour,
  weeks: 1,
};
const usual = (at: number) => (clock(at) < 1 ? 0.05 : 0.5);
// A quiet morning, then everybody works from the third hour on.
const busyFrom2 = (at: number) => (clock(at) < 2 ? 0.1 : 2);

const capacityOn = async (
  day: Partial<BookedPool>,
  hours: number,
  before?: readonly Signal[]
) => {
  const rows = await capturedPool({ ...pool, ...day }, hours * 60);
  const postgres = await template.clone();
  const { messages, states } = await sentMessages(postgres, rows, before);
  await postgres.close();
  const capacity = messages.filter(({ text }) => /apacity/u.test(text));
  for (const { reply, text } of capacity) {
    assert.equal(reply, !text.includes("· opened."), text);
  }
  return {
    at: capacity.map((message) => message.at),
    /** How much the best account had left at a time, of its tightest limit. */
    best: (at: number) => {
      const row = rows.findLast((r) => (r.at - start) / hour <= at);
      return Math.max(
        ...(row?.routes ?? [])
          .filter((r) => r.windows.length > 0)
          .map((r) =>
            Math.min(
              ...r.windows
                .filter((w) => w.claudeWindow !== "seven_day_fable")
                .map((w) => w.remaining)
            )
          )
      );
    },
    states,
    texts: capacity.map(({ text }) =>
      text.replace("At detection, current or forecast capacity: ", "")
    ),
  };
};

const warning = (provider = "claude") => `WARNING · ${provider} · opened. low.`;
const critical = (provider = "claude") =>
  `CRITICAL · ${provider} · updated. exhausted or near exhaustion.`;
const recovered = (provider = "claude") =>
  `RECOVERED · ${provider} · recovered. Capacity pressure cleared.`;

const lead = ([first = 0, second = 0]: readonly number[]) => second - first;

/** What is special about a day, and how many of its hours count. */
type Day = readonly [Partial<BookedPool>, number];

const calm = {
  "an ordinary day": [{ load: usual, weekUsed: () => 3000 }, 5],
  "an ordinary day with one model": [
    { load: usual, models: 1, weekUsed: () => 3000 },
    5,
  ],
  "a quiet pool with a tenth of its week left": [
    { load: () => 0.01, weekUsed: () => 9000 },
    5,
  ],
  "one account of four empty": [
    {
      load: (at, account) => (account === 0 ? 0 : usual(at)),
      weekUsed: (account) => (account === 0 ? 10_000 : 2000),
    },
    6,
  ],
  "a day that empties one account of four": [
    {
      busy: 2,
      load: (at, account) => (account === 0 ? busyFrom2(at) : 0.1),
      weekUsed: () => 2000,
    },
    4.5,
  ],
  "a rush of ten minutes": [
    {
      busy: 4,
      load: (at) => (clock(at) >= 3 && clock(at) < 3 + 1 / 6 ? 4 : 0.3),
      weekUsed: () => 5000,
    },
    5,
  ],
  "Fable’s week empty on every account": [
    {
      fableUsed: () => 10_000,
      load: usual,
      weekUsed: () => 3000,
    },
    4,
  ],
} satisfies Record<string, Day>;
test.each(Object.entries<Day>(calm))(
  "no capacity notice on %s",
  async (_, day) => {
    const { states, texts } = await capacityOn(...day);
    assert.deepEqual(texts, []);
    // Silence means something only where the rate is known, after the first hour.
    const known = states.filter((state) => state === "healthy").length;
    assert.ok(known > states.length * 0.95, `${known} of ${states.length}`);
  }
);

const short = {
  "a busy afternoon": [{ busy: 2, load: busyFrom2, weekUsed: () => 6000 }, 5],
  "a busy afternoon with Fable": [
    {
      busy: 2,
      fableUsed: () => 9900,
      load: busyFrom2,
      weekUsed: () => 6000,
    },
    4.5,
  ],
  "a busy afternoon with one account signed out": [
    {
      busy: 2,
      load: (at, account) => (account === 0 ? 0 : busyFrom2(at)),
      signedOut: (_at, account) => account === 0,
      weekUsed: () => 6000,
    },
    5,
  ],
  "a week that slowly runs out": [{ load: () => 0.3, weekUsed: () => 9500 }, 8],
} satisfies Record<string, Day>;
test.each(Object.entries<Day>(short))(
  "people hear before the end on %s",
  async (_, day) => {
    const { at, best, texts } = await capacityOn(...day);
    assert.deepEqual(texts, [warning(), critical()]);
    const [low = 0, out = 0] = at;
    assert.ok(best(low) > 200 && best(out) <= 200, `${best(low)} ${best(out)}`);
    assert.ok(lead(at) > 0.5 && lead(at) < 5, at.join(" "));
  }
);

test("a rush that empties full accounts within the hour warns in time", async () => {
  // Half an hour lasts what is there. The newest five minutes only confirm the
  // ones before them, because their bookings can still come back.
  const { at, texts } = await capacityOn(
    { busy: 8, load: (time) => (clock(time) < 2 ? 0.1 : 8), weekUsed: () => 0 },
    3
  );
  assert.deepEqual(texts, [warning(), critical()]);
  assert.ok(lead(at) >= 0.25, at.join(" "));
});

test("fourteen accounts give the same messages", async () => {
  const { at, texts } = await capacityOn(
    { accounts: 14, busy: 2, load: busyFrom2, weekUsed: () => 6000 },
    4.5
  );
  assert.deepEqual(texts, [warning(), critical()]);
  assert.ok(lead(at) > 0.5, at.join(" "));
});

test("three Codex models with only a week", async () => {
  const { at, texts } = await capacityOn(
    {
      busy: 2,
      load: busyFrom2,
      provider: "codex",
      real: 200,
      weekOnly: true,
      weekUsed: () => 5000,
    },
    7
  );
  assert.deepEqual(texts, [warning("codex"), critical("codex")]);
  assert.ok(lead(at) > 0.5, at.join(" "));
});

test("a week that a slow day leaves almost empty ends at night", async () => {
  const { texts } = await capacityOn(
    { load: (at) => (clock(at) < 3 ? 0.4 : 0.15), weekUsed: () => 9600 },
    9
  );
  assert.equal(texts[0], warning());
  assert.ok(texts.includes(critical()), texts.join("\n"));
  assert.ok(!texts.includes(recovered()), texts.join("\n"));
  assert.ok(texts.length <= 3, texts.join("\n"));
});

test("a refill ends the shortage, and new use can start the next one", async () => {
  const { texts } = await capacityOn(
    {
      busy: 2,
      load: busyFrom2,
      provider: "codex",
      weekUsed: () => 3000,
    },
    8
  );
  assert.deepEqual(texts, [
    warning("codex"),
    critical("codex"),
    recovered("codex"),
    warning("codex"),
    critical("codex"),
  ]);
});

test("a refill ends it once", async () => {
  const { at, texts } = await capacityOn(
    {
      busy: 2,
      load: (time) => (clock(time) < 4 ? 1.2 : 0.2),
      weekEnds: 5 * hour,
      weekUsed: () => 9000,
    },
    8
  );
  assert.deepEqual(texts, [warning(), critical(), recovered()]);
  // The week is whole again after five hours.
  const back = at[2] ?? 0;
  assert.ok(back > 5 && back < 5.5, `${back}`);
});

test("an almost empty week does not recover because people went home", async () => {
  const { at, texts } = await capacityOn(
    {
      busy: 2,
      load: (time) => (clock(time) < 3 ? 1.2 : 0),
      weekUsed: () => 9200,
    },
    8
  );
  assert.equal(texts[0], warning());
  assert.ok(!texts.includes(recovered()), texts.join("\n"));
  // Later ones are reminders, six hours apart.
  assert.ok(at.length <= 3, at.join(" "));
});

test.each(["critical", "warning"] as const)(
  "an entry left open as %s from before ends with one message",
  async (severity) => {
    const { texts } = await capacityOn(
      { load: usual, weekUsed: () => 3000 },
      4,
      [
        {
          details: "Capacity needs attention.",
          kind: "capacity",
          provider: "claude",
          severity,
        },
      ]
    );
    const opened =
      severity === "warning"
        ? warning()
        : critical().replace("updated", "opened");
    assert.deepEqual(texts, [opened, recovered()]);
  }
);

// An owner works half an hour outside the pool. Where the provider rarely says
// how much an account has left, all of it shows in one minute.
const outside = (points: number, steps: number) =>
  Array.from({ length: steps }, (_, step) => ({
    account: 1,
    at: start + 3 * hour + step * minute,
    points: points / steps,
  }));

test.each([
  ["at once", 1],
  ["over half an hour", 30],
] as const)(
  "an owner's use of half an account that shows %s gives no notice",
  async (_, steps) => {
    const { states, texts } = await capacityOn(
      {
        load: usual,
        outside: outside(5000, steps),
        weekUsed: () => 3000,
      },
      5
    );
    assert.deepEqual(texts, []);
    const known = states.filter((state) => state === "healthy").length;
    assert.ok(known > states.length * 0.95, `${known} of ${states.length}`);
  }
);

// A rate counts for four times as long as it was measured. So one step warns
// once four of it are more than all accounts have left together.
test("the same step in a small pool that is nearly used up warns, and ends", async () => {
  const small = {
    accounts: 3,
    load: () => 0.05,
    weekUsed: () => 8200,
  };
  const quiet = await capacityOn(small, 6);
  assert.deepEqual(quiet.texts, []);
  const { at, texts } = await capacityOn(
    { ...small, outside: outside(8000, 1) },
    9
  );
  assert.equal(texts[0], warning());
  assert.ok((at[0] ?? 0) >= 3 && (at[0] ?? 0) < 3.2, at.join(" "));
  // Not one message says that nobody can work, and it is over within hours.
  assert.deepEqual(texts.slice(1), [recovered()]);
});
