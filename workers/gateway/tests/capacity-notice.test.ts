import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { memoryState, testLayer } from "iii-effect";
import {
  deviceQueue,
  stoppableState,
} from "iii-effect-adapters/testing/device-notice";
import type { DeviceQueue } from "iii-effect-adapters/testing/device-notice";
import { test } from "vitest";

import { balanceDefaults } from "../src/balance-settings.ts";
import {
  dryWords,
  takeBackOver,
  tellDryAccounts,
} from "../src/capacity-notice.ts";
import { quotaRunway } from "../src/capacity-quota.ts";
import { capacityDefaults } from "../src/capacity-settings.ts";
import { capacityStoreLayer, keepSample } from "../src/capacity-store.ts";
import type { SampledAccount } from "../src/capacity.ts";
import { settings } from "../src/settings.ts";
import { historyDefaults } from "../src/usage/history-settings.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-15T12:00:00.000Z");
const at = (hours: number) => new Date(NOW + hours * HOUR).toISOString();

interface Used {
  readonly long?: number;
  readonly longResets?: string;
  readonly out?: true;
  readonly session?: number;
  readonly sessionResets?: string;
}

/** An account of which that much of the week and of the five hours is used. */
const claude = (index: string, used: Used): SampledAccount => {
  const { long, longResets = at(48), out, session, sessionResets } = used;
  const account = {
    available: true,
    index,
    kind: "claude",
    label: `claude-${index}`,
    quota: {
      ...(long !== undefined && {
        long: { minutes: 10_080, resetsAt: longResets, usedPercent: long },
      }),
      ...(session !== undefined && {
        session: {
          minutes: 300,
          resetsAt: sessionResets ?? at(4),
          usedPercent: session,
        },
      }),
    },
  };
  return out === undefined ? account : { ...account, out };
};

/** Runs a story on one worker whose accounts are read, and whose queue answers, as it says. */
const tell = async (
  story: (
    queue: DeviceQueue
  ) => Effect.Effect<
    void,
    unknown,
    Effect.Services<ReturnType<typeof tellDryAccounts>>
  >,
  own: { capacityWarningHours?: number; timeZone?: string } = {},
  state = memoryState()
) => {
  const { layer: notify, queue } = deviceQueue();
  const layer = Layer.mergeAll(
    notify,
    capacityStoreLayer,
    settings.of({
      ...historyDefaults,
      ...capacityDefaults,
      balance: balanceDefaults,
      caps: [],
      connectSeconds: 10,
      instances: [],
      listen: "",
      requestSeconds: 5,
      streamIdleSeconds: 120,
      streamTotalMinutes: 25,
      timeZone: "UTC",
      ...own,
    })
  ).pipe(
    Layer.provideMerge(
      testLayer({
        name: "gateway",
        state,
      })
    ),
    Layer.provideMerge(TestClock.layer())
  );
  await Effect.runPromise(story(queue).pipe(Effect.provide(layer)));
};

/** A reading `hours` from now of these accounts, and the look right after it. */
const look = (hours: number, ...accounts: SampledAccount[]) =>
  Effect.gen(function* readAndLook() {
    const time = NOW + hours * HOUR;
    yield* TestClock.setTime(time);
    yield* keepSample("main", { accounts, at: time }, 3);
    const told = yield* tellDryAccounts("main");
    yield* takeBackOver(["main"]);
    return told;
  });

const ofWeek = (index: string, long: number) =>
  claude(index, { long, session: 0 });

/** One account whose week is said to renew that many seconds later. */
const moved = (long: number, seconds: number) =>
  claude("a", {
    long,
    longResets: new Date(NOW + 48 * HOUR + seconds * 1000).toISOString(),
    session: 0,
  });

/** The same of accounts whose week is used that much, and whose five hours are not. */
const week = (hours: number, ...used: number[]) =>
  look(
    hours,
    ...used.map((long, index) => ofWeek(String.fromCodePoint(97 + index), long))
  );

const nextWeek = (long: number) =>
  ["a", "b"].map((index) =>
    claude(index, { long, longResets: at(216), session: 0 })
  );

test("a week that will be gone within the hours is told of once, and anew only once it came back", async () => {
  await tell(({ handed: said }) =>
    Effect.gen(function* story() {
      assert.equal(yield* week(0, 40, 40), 0);
      // 20 points an hour, 100 left: gone in five hours.
      assert.equal(yield* week(1, 50, 50), 1);
      assert.deepEqual(said, [
        {
          body: "Both accounts run out around 18:00 at the pace of the last 3 hours. First reset 17.12.2026, 12:00. In iii: Models.",
          deliveryId: said[0]?.deliveryId,
          title: "Claude: weekly limit runs out soon",
          urgency: "normal",
        },
      ]);
      assert.equal(yield* week(2, 60, 60), 0);
      // Quiet for hours, but nothing came back: the next burst is no news.
      for (const hours of [3, 5, 6, 7, 8]) {
        assert.equal(yield* week(hours, 60, 60), 0);
      }
      assert.equal(yield* week(8.5, 85, 85), 0);
      yield* look(60, ...nextWeek(10));
      assert.equal(yield* look(61, ...nextWeek(60)), 1);
      assert.equal(said.length, 2);
      assert.notEqual(said[0]?.deliveryId, said[1]?.deliveryId);
    })
  );
});

test("a notice is taken back once quota came back, and when another one takes its place", async () => {
  await tell(({ handed: said, takenBack }) =>
    Effect.gen(function* story() {
      yield* week(0, 40, 40);
      assert.equal(yield* week(1, 50, 50), 1);
      // Quiet, but nothing came back: what it said still stands.
      yield* week(6, 50, 50);
      assert.deepEqual(takenBack, []);
      // Gone hours later than told: "used up" takes the forecast's place.
      assert.equal(yield* week(12, 100, 100), 1);
      assert.deepEqual(takenBack, [said[0]?.deliveryId]);
      yield* week(13, 100, 100);
      assert.equal(takenBack.length, 1);
      yield* look(60, ...nextWeek(10));
      assert.deepEqual(
        takenBack,
        said.map(({ deliveryId }) => deliveryId)
      );
      yield* look(60.2, ...nextWeek(10));
      assert.equal(takenBack.length, 2);
    })
  );
});

test("a take-back that failed is asked for again, and holds up no new notice", async () => {
  await tell((notices) =>
    Effect.gen(function* story() {
      const { handed: said, takenBack } = notices;
      yield* week(0, 40, 40);
      yield* week(1, 50, 50);
      notices.takesBack = false;
      yield* look(60, ...nextWeek(10));
      yield* look(60.2, ...nextWeek(10));
      const first = said[0]?.deliveryId;
      assert.deepEqual(takenBack, [first, first]);
      assert.equal(yield* look(61, ...nextWeek(60)), 1);
      assert.notEqual(said[1]?.deliveryId, first);
      // The new one is on record now, told: neither is told of again, and the old one is asked for.
      takenBack.length = 0;
      assert.equal(yield* look(61.2, ...nextWeek(62)), 0);
      assert.equal(said.length, 2);
      assert.deepEqual(takenBack, [first]);
      notices.takesBack = true;
      yield* look(61.4, ...nextWeek(62));
      assert.deepEqual(takenBack, [first, first]);
      yield* look(61.6, ...nextWeek(62));
      assert.equal(takenBack.length, 2);
    })
  );
});

test("one whose place another took is asked for until it is taken back, over the end of both", async () => {
  await tell((notices) =>
    Effect.gen(function* story() {
      const { handed: said, takenBack } = notices;
      yield* week(0, 40, 40);
      yield* week(1, 50, 50);
      notices.takesBack = false;
      // Gone hours later than told: "used up" takes the forecast's place.
      assert.equal(yield* week(12, 100, 100), 1);
      yield* look(60, ...nextWeek(10));
      notices.takesBack = true;
      takenBack.length = 0;
      yield* look(60.2, ...nextWeek(10));
      assert.deepEqual(
        takenBack,
        said.map(({ deliveryId }) => deliveryId)
      );
      yield* look(60.4, ...nextWeek(10));
      assert.equal(takenBack.length, 2);
    })
  );
});

test("a stop while another notice takes a forecast's place loses neither", async () => {
  const { starts, state, stops } = stoppableState();
  await tell(
    (notices) =>
      Effect.gen(function* story() {
        const { handed: said, takenBack } = notices;
        yield* week(0, 40, 40);
        // Told: gone at 18:00.
        assert.equal(yield* week(1, 50, 50), 1);
        const forecast = said[0]?.deliveryId;
        // Gone over an hour sooner, and the gateway stops before the queue has that.
        notices.answer = "OutboxUnavailable";
        notices.takesBack = false;
        assert.equal(yield* week(4.9, 100, 100), 0);
        assert.deepEqual(takenBack, [forecast]);
        notices.answer = "accepted";
        notices.takesBack = true;
        // The next stop is while the forecast is taken back.
        notices.whenAskedBack = () => {
          stops();
        };
        // Less than an hour from the end that was told by now.
        assert.equal(yield* week(5.1, 100, 100), 1);
        assert.equal(said.at(-1)?.title, "Claude: weekly limit used up");
        assert.equal(said.at(-1)?.deliveryId, said.at(-2)?.deliveryId);
        notices.whenAskedBack = undefined;
        starts();
        assert.equal(yield* week(6, 100, 100), 0);
        assert.deepEqual(takenBack, [forecast, forecast, forecast]);
        yield* week(6.2, 100, 100);
        assert.equal(takenBack.length, 3);
      }),
    {},
    state
  );
});

/** A Claude and a Codex account, whose weeks are used that much. */
const both = (hours: number, first: number, second: number) =>
  look(hours, ofWeek("a", first), { ...ofWeek("b", second), kind: "codex" });

test("a take-back holds up no warning of another kind, and is not lost where that one is not taken", async () => {
  await tell((notices) =>
    Effect.gen(function* story() {
      const { handed: said, takenBack } = notices;
      yield* both(0, 100, 10);
      const claudes = said[0]?.deliveryId;
      assert.equal(said.length, 1);
      const handedBefore: number[] = [];
      notices.whenAskedBack = () => {
        handedBefore.push(said.length);
      };
      notices.answer = "OutboxUnavailable";
      // Claude's week is back, and Codex is used up.
      assert.equal(yield* both(1, 10, 100), 0);
      assert.deepEqual(handedBefore, [2]);
      assert.deepEqual(takenBack, [claudes]);
      notices.answer = "accepted";
      assert.equal(yield* both(1.2, 10, 100), 1);
      assert.equal(said.at(-1)?.title, "Codex: weekly limit used up");
      assert.equal(takenBack.length, 1);
    })
  );
});

test("at zero hours what stands is taken back", async () => {
  await tell(({ handed: said, takenBack }) =>
    Effect.gen(function* story() {
      yield* week(0, 40, 40);
      assert.equal(yield* week(1, 50, 50), 1);
      const now = yield* settings.get;
      const off = settings.of({ ...now, capacityWarningHours: 0 });
      assert.equal(yield* week(1.2, 50, 50).pipe(Effect.provide(off)), 0);
      assert.deepEqual(takenBack, [said[0]?.deliveryId]);
      yield* week(1.4, 50, 50).pipe(Effect.provide(off));
      assert.equal(takenBack.length, 1);
    })
  );
});

/** Both accounts in their next five hours. */
const nextFive = (session: number) =>
  ["a", "b"].map((index) =>
    claude(index, { long: 40, session, sessionResets: at(9) })
  );

const five = (index: string, session: number, long = 30) =>
  claude(index, { long, session });

test("five hours that will be gone while the week lasts are told of by their own name and pace", async () => {
  await tell(
    ({ handed: said }) =>
      Effect.gen(function* story() {
        yield* look(0, five("a", 20), five("b", 100));
        // 40 points in the last hour, 40 left: gone in an hour, back at 16:00 UTC.
        assert.equal(yield* look(1, five("a", 60), five("b", 100)), 1);
        assert.deepEqual(
          said.map(({ body, title }) => [title, body]),
          [
            [
              "Claude: 5-hour limit runs out soon",
              "Both accounts run out around 15:00 at the pace of the last hour. First reset 17:00. In iii: Models.",
            ],
          ]
        );
        assert.equal(yield* look(1.5, five("a", 100), five("b", 100)), 0);
        // Their next five hours, and the same again in them.
        yield* look(5, ...nextFive(10));
        assert.equal(yield* look(6, ...nextFive(70)), 1);
      }),
    { timeZone: "Europe/Madrid" }
  );
});

test("an account the week holds back has no five hours either, and one without that limit goes on", async () => {
  await tell(({ handed: said }) =>
    Effect.gen(function* story() {
      yield* look(0, five("a", 20), five("b", 0, 100));
      assert.equal(yield* look(1, five("a", 60), five("b", 0, 100)), 1);
      assert.match(said[0]?.title ?? "", /5-hour/u);
    })
  );
  await tell(() =>
    Effect.gen(function* story() {
      const weekly = claude("b", { long: 10 });
      yield* look(0, five("a", 20), weekly);
      assert.equal(yield* look(1, five("a", 60), weekly), 0);
    })
  );
});

test("a week that ends no later than the five hours is told of alone", async () => {
  await tell(({ handed: said }) =>
    Effect.gen(function* story() {
      assert.equal(yield* look(0, five("a", 100, 100)), 1);
      assert.deepEqual(
        said.map(({ body, title }) => [title, body]),
        [
          [
            "Claude: weekly limit used up",
            "The account has nothing left of it. First reset 17.12.2026, 12:00. In iii: Models.",
          ],
        ]
      );
    })
  );
});

test("without a device nothing is sent, and a notice not taken goes again under its own id", async () => {
  await tell((notices) =>
    Effect.gen(function* story() {
      notices.device = false;
      yield* week(0, 40);
      assert.equal(yield* week(1, 70), 0);
      assert.equal(notices.handed.length, 0);
      notices.device = true;
      notices.answer = "OutboxUnavailable";
      assert.equal(yield* week(1.2, 75), 0);
      notices.answer = "accepted";
      assert.equal(yield* week(1.4, 80), 1);
      assert.equal(notices.handed.length, 2);
      assert.equal(
        notices.handed[0]?.deliveryId,
        notices.handed[1]?.deliveryId
      );
    })
  );
});

test("zero hours never tells, nor does a reading older than two samples", async () => {
  await tell(
    ({ handed: said }) =>
      Effect.gen(function* story() {
        yield* week(0, 40);
        assert.equal(yield* week(1, 100), 0);
        assert.equal(said.length, 0);
      }),
    { capacityWarningHours: 0 }
  );
  await tell((notices) =>
    Effect.gen(function* story() {
      notices.device = false;
      yield* week(0, 100);
      notices.device = true;
      yield* TestClock.adjust("21 minutes");
      assert.equal(yield* tellDryAccounts("main"), 0);
      assert.equal(notices.handed.length, 0);
    })
  );
});

const OTHERS = ["b", "c", "d", "e"];

test("accounts with quota left are never said to be used up: unread or renewed ones", async () => {
  for (const others of [
    OTHERS.map((index) => claude(index, {})),
    OTHERS.map((index) =>
      claude(index, { long: 100, longResets: at(-1), session: 0 })
    ),
    [
      ...["b", "c", "d"].map((index) => claude(index, { long: 100 })),
      claude("e", { long: 100, longResets: at(0), session: 0 }),
    ],
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- each world is built and closed before the next.
    await tell(({ handed: said }) =>
      Effect.gen(function* story() {
        yield* look(0, ofWeek("a", 60), ...others);
        assert.equal(yield* look(1, ofWeek("a", 70), ...others), 0);
        assert.deepEqual(said, []);
      })
    );
  }
});

test("an account nobody can use neither hides that the others are used up nor lends them its quota", async () => {
  await tell(({ handed: said }) =>
    Effect.gen(function* story() {
      const spent = OTHERS.map((index) => claude(index, { long: 100 }));
      const out = claude("a", { long: 30, out: true });
      assert.equal(yield* look(0, out, ...spent), 1);
      assert.match(said[0]?.body ?? "", /^All 4 accounts have nothing left/u);
    })
  );
  await tell(({ handed: said }) =>
    Effect.gen(function* story() {
      const off = claude("a", { long: 100, longResets: at(2), out: true });
      yield* look(0, off, ofWeek("b", 60));
      assert.equal(yield* look(1, off, ofWeek("b", 80)), 1);
      assert.match(said[0]?.body ?? "", /^The account runs out around 14:00/u);
    })
  );
});

test("another account ends a dry spell, so the next one is news", async () => {
  await tell(() =>
    Effect.gen(function* story() {
      yield* week(0, 60);
      assert.equal(yield* week(1, 80), 1);
      assert.equal(yield* week(1.5, 85, 0), 0);
      assert.equal(yield* week(4, 100, 90), 1);
    })
  );
});

test("a reset that moves by seconds is the same window", async () => {
  await tell(() =>
    Effect.gen(function* story() {
      yield* look(0, moved(70, 0));
      assert.equal(yield* look(1, moved(95, 1)), 1);
    })
  );
});

/** One account whose week renews at that very second. */
const until = (index: string, long: number, resets: string) =>
  claude(index, { long, longResets: resets, session: 0 });

test("a reset counts to the second: one a moment ahead gives its quota back, on either side of a round minute", async () => {
  await tell(({ handed: said }) =>
    Effect.gen(function* story() {
      const soon = new Date(NOW + HOUR + 70_000).toISOString();
      yield* look(0, until("a", 100, soon), ofWeek("b", 25));
      // 15 points an hour: b alone would be gone in four hours, but a is back in a minute.
      assert.equal(yield* look(1, until("a", 100, soon), ofWeek("b", 40)), 0);
      assert.deepEqual(said, []);
    })
  );
  await tell(() =>
    Effect.gen(function* story() {
      const edge = NOW + 48 * HOUR + 150_000;
      const a = (long: number, more: number) =>
        until("a", long, new Date(edge + more).toISOString());
      yield* look(0, a(70, 0));
      assert.equal(yield* look(1, a(95, 1000)), 1);
    })
  );
});

/** An account whose vendor names no reset; without a figure, one nobody has read. */
const noReset = (long?: number): SampledAccount => ({
  ...claude("a", {}),
  quota:
    long === undefined ? {} : { long: { minutes: 10_080, usedPercent: long } },
});

test("a first figure is no use of the last hours", async () => {
  await tell(({ handed: said }) =>
    Effect.gen(function* story() {
      yield* look(0, noReset());
      assert.equal(yield* look(1, noReset(80)), 0);
      assert.deepEqual(said, []);
    })
  );
});

/** Both accounts after a used reset. */
const later = (long: number) =>
  ["a", "b"].map((index) => until(index, long, at(200)));

test("quota that came back and ran out again is news, by a used reset", async () => {
  await tell(({ handed: said }) =>
    Effect.gen(function* story() {
      assert.equal(yield* week(0, 100, 100), 1);
      yield* look(10, ...later(0));
      assert.equal(yield* look(42, ...later(100)), 1);
      assert.equal(said.length, 2);
    })
  );
});

test("a used reset is seen though the pace says at once that it runs out again", async () => {
  await tell(({ handed: said }) =>
    Effect.gen(function* story() {
      yield* look(0, five("a", 40));
      assert.equal(yield* look(0.5, five("a", 80)), 1);
      const again = claude("a", {
        long: 30,
        session: 10,
        sessionResets: at(6),
      });
      assert.equal(yield* look(0.7, again), 1);
      assert.notEqual(said[0]?.deliveryId, said[1]?.deliveryId);
    })
  );
});

test("a proxy that started again and has read nobody makes nothing news", async () => {
  await tell(({ handed: said }) =>
    Effect.gen(function* story() {
      assert.equal(yield* week(0, 100, 100), 1);
      assert.equal(yield* look(0.2, claude("a", {}), claude("b", {})), 0);
      assert.equal(yield* week(0.4, 100, 100), 0);
      assert.equal(said.length, 1);
      assert.equal(said[0]?.urgency, "urgent");
    })
  );
});

test("a week that ends as it was told is told of once", async () => {
  await tell(({ handed: said }) =>
    Effect.gen(function* story() {
      for (let step = 0; step < 40; step += 1) {
        yield* week(step / 6, Math.min(100, 40 + (20 * step) / 6));
      }
      assert.deepEqual(
        said.map(({ title }) => title),
        ["Claude: weekly limit runs out soon"]
      );
    })
  );
});

test("an unpaid account that is tried again every half hour makes nothing news", async () => {
  await tell(({ handed: said }) =>
    Effect.gen(function* story() {
      for (let step = 0; step < 18; step += 1) {
        const isTried = step % 4 === 3;
        const unpaid = isTried
          ? claude("b", { long: 30 })
          : claude("b", { long: 30, out: true });
        yield* look(step / 6, ofWeek("a", 100), unpaid);
      }
      assert.equal(said.length, 1);
      // Paid, and read again: when that is gone too, it is news.
      yield* look(3.2, ofWeek("a", 100), claude("b", { long: 31 }));
      yield* look(9, ofWeek("a", 100), claude("b", { long: 100 }));
      assert.equal(said.length, 2);
    })
  );
});

/** An account that works from nine to seven, 40 points an hour, on the day of that hour. */
const workday = (hours: number): Used => {
  // The day begins at midnight, twelve hours before the clock of these tests.
  const time = (hours + 12) % 24;
  const window = Math.floor((time - 9) / 5);
  const isAtWork = window === 0 || window === 1;
  const start = hours - time + 9 + 5 * window;
  return isAtWork
    ? {
        long: 30,
        longResets: at(400),
        session: Math.min(100, 40 * (hours - start)),
        sessionResets: at(start + 5),
      }
    : { long: 30, longResets: at(400), session: 0, sessionResets: at(-1) };
};

test.each([
  ["whose week is spent", { long: 100, longResets: at(120), session: 0 }],
  ["that signed out", { long: 30, out: true, session: 100 }],
  ["that is as busy", undefined],
] as const)(
  "five hours that run out every day are told of every day, beside one %s",
  async (_, other) => {
    await tell(({ handed: said }) =>
      Effect.gen(function* story() {
        const days = new Set<number>();
        for (let step = 0; step < 60 * 3; step += 1) {
          const hours = step / 3;
          const a = workday(hours);
          // The first day both work.
          const b = other === undefined || hours < 6 ? a : other;
          if ((yield* look(hours, claude("a", a), claude("b", b))) > 0) {
            days.add(Math.floor((hours + 12) / 24));
          }
        }
        assert.deepEqual([...days], [0, 1, 2]);
        assert.ok(said.length <= 7, String(said.length));
      })
    );
  }
);

/** Four accounts whose five hours begin one after the other, used at 1.3 times what those allow. */
const busyDay = (hours: number) => {
  const spent = new Map<string, number>();
  const step = 1 / 6;
  return Array.from({ length: hours * 6 }, (_, index) => {
    const now = index * step;
    let need = ((4 * 100) / 5) * 1.3 * step;
    return [0, 1.25, 2.5, 3.75].map((first, name) => {
      const window = Math.floor((now + first) / 5);
      const key = `${name}/${window}`;
      const used = Math.min(100, (spent.get(key) ?? 0) + need);
      need -= used - (spent.get(key) ?? 0);
      spent.set(key, used);
      return claude(String(name), {
        long: 30,
        session: used,
        sessionResets: at((window + 1) * 5 - first),
      });
    });
  });
};

test("five hours that are too few all day are told of now and then, not at every renewal", async () => {
  await tell(({ handed: said }) =>
    Effect.gen(function* story() {
      for (const [index, accounts] of busyDay(24).entries()) {
        yield* look(index / 6, ...accounts);
      }
      assert.ok(said.length >= 1 && said.length <= 3, String(said.length));
    })
  );
});

const lasting = (index: string, minutes: number): SampledAccount => ({
  ...claude(index, {}),
  quota: { long: { minutes, resetsAt: at(20), usedPercent: 100 } },
});

test("a limit is named by its length, and by none where the accounts' differ", async () => {
  for (const [lengths, name] of [
    [[1440], "daily limit"],
    [[43_200], "monthly limit"],
    [[44_640], "monthly limit"],
    [[1440, 10_080], "limit"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- each world is built and closed before the next.
    await tell(({ handed: said }) =>
      Effect.gen(function* story() {
        const accounts = lengths.map((minutes, index) =>
          lasting(String(index), minutes)
        );
        assert.equal(yield* look(0, ...accounts), 1);
        assert.equal(said[0]?.title, `Claude: ${name} used up`);
      })
    );
  }
});

test("a queue in trouble is asked once a look", async () => {
  await tell((queue) =>
    Effect.gen(function* story() {
      queue.answer = "OutboxUnavailable";
      const codex = { ...ofWeek("b", 100), kind: "codex" };
      assert.equal(yield* look(0, ofWeek("a", 100), codex), 0);
      assert.equal(queue.handed.length, 1);
      queue.answer = "accepted";
      assert.equal(yield* look(0.2, ofWeek("a", 100), codex), 2);
      assert.deepEqual(
        queue.handed.slice(1).map(({ title }) => title),
        ["Claude: weekly limit used up", "Codex: weekly limit used up"]
      );
    })
  );
});

test("the title names the instance where there are several", () => {
  const quota = quotaRunway(
    [{ accounts: [claude("a", { long: 100 })], at: NOW }],
    "claude",
    "long",
    NOW,
    3
  );
  assert.ok(quota !== undefined);
  assert.equal(
    dryWords({
      at: "home",
      dry: { at: NOW, usedUp: true },
      limit: "weekly limit",
      now: NOW,
      runway: quota.runway,
      timeZone: "UTC",
    }).title,
    "Claude on home: weekly limit used up"
  );
});
