// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { accountsList, poolMode } from "../../src/contracts.ts";
import { SAMPLE_NOW, sampleList } from "../../ui/fixtures/sample.ts";
import { personalLimits } from "../../ui/src/pool/live-limits.ts";
import type { Account, LimitWindow } from "../../ui/src/types.ts";
import { renderModels } from "./models.ts";

const minute = 60_000;
const stamp = (delay: number) => new Date(SAMPLE_NOW + delay).toISOString();
const win = (name: string, leftPercent: number, delay = 130 * minute) => ({
  leftPercent,
  name,
  resetsAt: stamp(delay),
});
const limits = (...windows: LimitWindow[]) => ({
  observedAt: stamp(-minute),
  signals: {},
  windows,
});
const account = (index: string, ...windows: LimitWindow[]): Account => ({
  available: true,
  cooldowns: [],
  enabled: true,
  index,
  kind: "claude",
  label: index,
  limits: limits(...windows),
  modelLimits: {},
  status: "active",
});
const start = async (
  read: () => readonly Account[] | Promise<readonly Account[]>,
  weeklyReservePercent?: number
) => {
  vi.useFakeTimers({
    toFake: [
      "Date",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
    ],
  });
  vi.setSystemTime(SAMPLE_NOW);
  const host = fakeConsole(async (id) => {
    if (id === poolMode.id) {
      return { mode: "personal" };
    }
    if (id === accountsList.id) {
      const list = { ...sampleList, accounts: await read() };
      return weeklyReservePercent === undefined
        ? list
        : { ...list, weeklyReservePercent };
    }
    throw new Error("History unavailable");
  });
  const container = await renderModels(host);
  const section = () =>
    container.querySelector('[aria-label="Left right now"]');
  return { container, section, host };
};

test("each reported limit counts a subscription once, including empty accounts and tied resets", async () => {
  const scoped = (left: number) => ({
    "claude-fable-5-2": limits(win("7d_oi", left)),
  });
  const first = {
    ...account("first", win("5h", 80), win("7d", 30)),
    modelLimits: scoped(8),
  };
  const empty = {
    ...account("empty", { ...win("5h", 40), limitReached: true }, win("7d", 0)),
    modelLimits: scoped(0),
  };
  const { section } = await start(() => [
    first,
    empty,
    account("unread"),
    { ...first, enabled: false, index: "off" },
    { ...first, status: "unauthorized", index: "out" },
    { ...first, index: "another", kind: "xai" },
  ]);
  const block = section();
  assert.ok(block);
  assert.equal(block.querySelectorAll("h3").length, 1);
  const buttons = block.querySelectorAll("button");
  assert.equal(buttons.length, 3);
  const [session] = buttons;
  assert.ok(session);
  assert.match(
    session.textContent ?? "",
    /Session40%2\/3 readNext reset in 2h 10m/u
  );
  assert.deepEqual(
    [...session.querySelectorAll<HTMLElement>("[data-level]")].map(
      (e) => e.dataset.level
    ),
    ["good", "empty", "unknown"]
  );
  assert.match(buttons[1]?.textContent ?? "", /Weekly15%/u);
  assert.match(buttons[2]?.textContent ?? "", /Fable4%/u);
  assert.ok(buttons[2]?.querySelector('[data-level="reserve"]'));
  const tip = block.querySelector<HTMLElement>('[role="tooltip"]');
  assert.ok(tip);
  assert.equal(tip.hidden, true);
  act(() => {
    session.focus();
  });
  assert.equal(tip.hidden, false);
  assert.match(tip.textContent ?? "", /\+60 points/u);
  act(() => {
    session.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
  });
  assert.ok(tip.hidden);
  act(() => {
    session.click();
  });
  assert.equal(tip.hidden, false);
});

test("resets stated a second apart come back together, and one an hour later does not", () => {
  const restored = (apart: number) =>
    personalLimits(
      [
        account("a", win("7d", 40)),
        account("b", win("7d", 20, 130 * minute + apart)),
      ],
      SAMPLE_NOW
    )[0]?.rows.find((row) => row.name === "Weekly")?.balance?.restored;
  assert.equal(restored(0), 70);
  assert.equal(restored(1000), 70);
  assert.equal(restored(60 * minute), 30);
});

test("all personal bars use the configured weekly reserve, including its boundary", async () => {
  const { section } = await start(
    () => [account("a", win("5h", 45), win("7d", 46), win("7d_opus", 44))],
    45
  );
  const block = section();
  assert.ok(block);
  assert.deepEqual(
    [...block.querySelectorAll<HTMLElement>("button [data-level]")].map(
      (e) => e.dataset.level
    ),
    ["reserve", "good", "reserve"]
  );
  assert.match(block.textContent ?? "", /45% reserve/u);
});

test("a zero reserve leaves only empty subscriptions red", async () => {
  const { section } = await start(
    () => [account("a", win("5h", 0), win("7d", 1))],
    0
  );
  const block = section();
  assert.ok(block);
  assert.deepEqual(
    [...block.querySelectorAll<HTMLElement>("button [data-level]")].map(
      (e) => e.dataset.level
    ),
    ["empty", "good"]
  );
});

test("a reset expires between ticks, an older week lasts until its own reset", async () => {
  const older = {
    ...account("only"),
    limits: {
      ...limits(win("7d", 38), win("5h", 1, 7000)),
      observedAt: stamp(-120 * minute),
    },
  };
  const { section } = await start(() => [older]);
  assert.match(section()?.textContent ?? "", /Session1%Resets in <1m/u);
  assert.equal(section()?.textContent?.match(/read 2h ago/gu)?.length, 1);
  assert.match(
    section()?.querySelector("h3")?.textContent ?? "",
    /read 2h ago/u
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(7000);
  });
  const block = section();
  assert.ok(block);
  assert.match(block.textContent ?? "", /Session—Refilled, not read yet/u);
  assert.match(block.textContent ?? "", /Weekly38%Resets in 2h 9m/u);
  assert.match(block.querySelector("h3")?.textContent ?? "", /read 2h ago/u);
  assert.equal(block.querySelectorAll("button .pool-live-fill").length, 1);
  assert.doesNotMatch(block.textContent ?? "", /Fable|100%/u);
});

const readBefore = (hours: number, ...rows: Account[]) =>
  rows.map((row) => ({
    ...row,
    limits: { ...row.limits, observedAt: stamp(-hours * 60 * minute) },
  }));

test("an age that holds for only some of a row's accounts says it is the oldest", async () => {
  const fresh = account("fresh", win("7d", 60));
  const mixed = await start(() => [
    fresh,
    ...readBefore(50, account("old", win("7d", 40))),
  ]);
  assert.match(mixed.section()?.textContent ?? "", /oldest read 2d 2h ago/u);
});

test("an age all of a row's accounts share is said plainly", async () => {
  const same = await start(() =>
    readBefore(3, account("a", win("7d", 60)), account("b", win("7d", 40)))
  );
  const text = same.section()?.textContent ?? "";
  assert.match(text, /read 3h ago/u);
  assert.doesNotMatch(text, /oldest/u);
});

test("the detail gives the same age as the row and a date with its full year", async () => {
  const { section } = await start(() =>
    readBefore(26, account("a", win("7d", 60)))
  );
  const tip = section()?.querySelector('[role="tooltip"]')?.textContent ?? "";
  assert.match(tip, /1d 2h ago/u);
  assert.doesNotMatch(tip, /1 day ago/u);
  assert.match(tip, /Next reset 14\.03\.2026, \d{2}:\d{2}/u);
});

/** Used up and cooling down: the proxy sends it nothing, so its reading only gets older. */
const resting = (hours: number, row: Account): Account[] =>
  readBefore(hours, row).map((old) => ({
    ...old,
    available: false,
    nextRetryAt: stamp(60 * minute),
  }));

test("an account that is cooling down is named on its own and never ages the others", async () => {
  const { container, section } = await start(() => [
    account("a", win("7d", 60), win("5h", 80)),
    account("b", win("7d", 40), win("5h", 80)),
    ...resting(119, account("spent", win("7d", 0))),
  ]);
  const text = section()?.textContent ?? "";
  assert.match(text, /1 of 3 cooling down, last read 4d 23h ago/u);
  // Once under the bars and once in the week's own detail.
  assert.equal(text.match(/4d 23h/gu)?.length, 2);
  assert.doesNotMatch(
    section()?.querySelector("h3")?.textContent ?? "",
    /ago/u
  );
  assert.match(
    text,
    /3 of 3 read · 1m ago · 1 of 3 cooling down, last read 4d 23h ago/u
  );
  assert.match(
    container.querySelector("[data-weekly-gauges]")?.textContent ?? "",
    /Read1m ago · 1 of 3 cooling down, last read 4d 23h ago/u
  );
});

test("several cooling accounts read at different times say which age is the oldest", async () => {
  const { section } = await start(() => [
    account("a", win("7d", 6)),
    ...resting(73, account("b", win("7d", 0))),
    ...resting(42, account("c", win("7d", 0))),
  ]);
  assert.match(
    section()?.textContent ?? "",
    /2 of 3 cooling down, oldest read 3d 1h ago/u
  );
});

test("used-up and refused accounts are named too, and never age the others", async () => {
  const usedUp = await start(() => [
    account("a", win("7d", 60)),
    ...readBefore(119, account("spent", win("7d", 0))),
  ]);
  const text = usedUp.section()?.textContent ?? "";
  assert.match(text, /1 of 2 used up, last read 4d 23h ago/u);
  assert.equal(text.match(/oldest/gu), null);

  const refused = await start(() => [
    account("a", win("7d", 60)),
    ...readBefore(30, account("b", win("7d", 40))).map((row) => ({
      ...row,
      available: false,
    })),
  ]);
  assert.match(
    refused.section()?.textContent ?? "",
    /1 of 2 refused right now, last read 1d 6h ago/u
  );
  assert.match(
    refused.container.querySelector(".pool-capacity-row")?.textContent ?? "",
    /1 of 2 refused right now, last read 1d 6h ago/u
  );
});

test("a model week that was not read for days gives its own age and leaves the lab's alone", async () => {
  const { container, section } = await start(() => [
    {
      ...account("a", win("5h", 80), win("7d", 60)),
      modelLimits: {
        "claude-fable-5-2": {
          ...limits(win("7d_oi", 0, 2 * 24 * 60 * minute)),
          observedAt: stamp(-72 * 60 * minute),
        },
      },
    },
  ]);
  const block = section();
  assert.doesNotMatch(block?.querySelector("h3")?.textContent ?? "", /ago/u);
  const notes = [...(block?.querySelectorAll("button") ?? [])].map(
    (row) => /read \d.*ago/u.exec(row.textContent ?? "")?.[0]
  );
  assert.deepEqual(notes, [undefined, undefined, "read 3d ago"]);
  assert.doesNotMatch(
    container.querySelector("[data-weekly-gauges]")?.textContent ?? "",
    /3d ago/u
  );
});

/** An account whose Fable week was read some hours ago, apart from its other limits. */
const withFable = (row: Account, hours: number, left = 0, delay = 48 * 60) => ({
  ...row,
  modelLimits: {
    "claude-fable-5-2": {
      ...limits(win("7d_oi", left, delay * minute)),
      observedAt: stamp(-hours * 60 * minute),
    },
  },
});
const fableRow = (section: Element | null) =>
  [...(section?.querySelectorAll(".pool-live-row") ?? [])]
    .find((row) => (row.textContent ?? "").startsWith("Fable"))
    ?.querySelector("button")?.textContent ?? "";

test("a model week of an account that is cooling down gives its age too", async () => {
  const { section } = await start(() => [
    {
      ...withFable(account("a", win("5h", 80), win("7d", 60)), 72),
      available: false,
      nextRetryAt: stamp(60 * minute),
    },
  ]);
  assert.match(fableRow(section()), /1 of 1 cooling down, last read 3d ago/u);
});

test("a model week read together with the lab's other limits does not repeat their age", async () => {
  const { section } = await start(() => [
    account("a", win("7d", 60)),
    ...readBefore(26, withFable(account("b", win("7d", 40)), 26, 50)),
  ]);
  assert.match(
    section()?.querySelector("h3")?.textContent ?? "",
    /oldest read 1d 2h ago/u
  );
  assert.doesNotMatch(fableRow(section()), /ago/u);
});

test("a cooling account's model week read with its other limits does not repeat their age", async () => {
  const { section } = await start(() =>
    resting(72, withFable(account("a", win("7d", 60)), 72, 50))
  );
  assert.match(
    section()?.textContent ?? "",
    /1 of 1 cooling down, last read 3d ago/u
  );
  assert.doesNotMatch(fableRow(section()), /ago/u);
});

test("a subscription whose session and week were read apart gives the older age", async () => {
  const { section } = await start(() => [
    ...readBefore(3, {
      ...account("a", win("5h", 80, 60 * minute)),
      email: "same@example.com",
    }),
    { ...account("b", win("7d", 60)), email: "same@example.com" },
  ]);
  assert.match(
    section()?.querySelector("h3")?.textContent ?? "",
    /read 3h ago/u
  );
});

test("a model row with a refilled week says how many, beside the age of the others", async () => {
  const { section } = await start(() => [
    withFable(account("a", win("7d", 60)), 100, 10, -60),
    withFable(account("b", win("7d", 40)), 72, 50),
  ]);
  assert.match(fableRow(section()), /1 refilled, not read yet · read 3d ago/u);
});

test("a last sliver is shown and announced as less than one percent, never as nothing", async () => {
  const { container, section } = await start(() => [
    account("a", win("7d", 0.4)),
  ]);
  const shown = [
    section(),
    ...[
      ".pool-gauge-value",
      ".pool-weekly-percent",
      ".gateway-ui-account .gateway-ui-windows",
    ].map((place) => container.querySelector(place)),
  ].map((place) => place?.textContent ?? "");
  for (const text of shown) {
    assert.match(text, /<1%/u);
    assert.doesNotMatch(text, /(?<!\d)0%/u);
  }
  assert.equal(
    container.querySelector(".pool-weekly-amount")?.textContent,
    "<0.01 of 1"
  );
  const spoken = [
    ".gateway-ui-account [role=meter]",
    ".pool-capacity-row meter",
  ].map((meter) =>
    container.querySelector(meter)?.getAttribute("aria-valuetext")
  );
  assert.deepEqual(spoken, ["<1%", "<1%"]);
});

const rests = (...rows: Account[]) =>
  personalLimits(rows, SAMPLE_NOW)[0]?.readings.map((each) => each.rest);

test("subscriptions that share an allowance rest only when none of them can use it", () => {
  const rest = { available: false, nextRetryAt: stamp(60 * minute) };
  const one = { ...account("a", win("7d", 0)), email: "same@example.com" };
  const two = { ...one, index: "b" };
  assert.deepEqual(rests({ ...one, ...rest }, { ...two, ...rest }), [
    "cooling",
  ]);
  const usable = { ...two, limits: limits(win("7d", 30)) };
  assert.deepEqual(rests({ ...one, ...rest }, usable), [null]);
  assert.deepEqual(rests(usable, { ...one, ...rest }), [null]);
});

test("an account that is cooling down counts even when it was never read", async () => {
  const { section } = await start(() => [
    account("a", win("7d", 60)),
    ...resting(30, account("b", win("7d", 0))),
    ...resting(30, account("c")),
  ]);
  assert.match(
    section()?.textContent ?? "",
    /2 of 3 cooling down, last read 1d 6h ago/u
  );
});

test("a dial whose accounts are all cooling down still says when they were read", async () => {
  const { container } = await start(() =>
    resting(0.5, account("a", win("7d", 20)))
  );
  assert.match(
    container.querySelector("[data-weekly-gauges]")?.textContent ?? "",
    /Read1 of 1 cooling down, last read 30m ago/u
  );
});

test("the age stands beside the lab's name also when its rows were read at different times", async () => {
  const { section } = await start(() => [
    account("a", win("5h", 80), win("7d", 60)),
    ...readBefore(26, account("b", win("7d", 40))),
  ]);
  const block = section();
  assert.match(
    block?.querySelector("h3")?.textContent ?? "",
    /oldest read 1d 2h ago/u
  );
  assert.equal(block?.textContent?.match(/oldest read/gu)?.length, 1);
});

test("the dial, the bars and the table show one figure, never more than is left", async () => {
  const { container, section } = await start(() => [
    account("a", win("7d", 58)),
    account("b", win("7d", 21)),
  ]);
  assert.match(section()?.textContent ?? "", /Weekly39%/u);
  assert.equal(
    container.querySelector(".pool-gauge-value span")?.textContent,
    "39%"
  );
  assert.equal(
    container.querySelector(".pool-weekly-percent")?.textContent,
    "39%"
  );
  // The bars' detail too, which a screen reader hears with the row.
  assert.match(section()?.textContent ?? "", /39% left · 2 of 2 read/u);
  assert.doesNotMatch(container.textContent ?? "", /40%|39\.5/u);
});

test("an account says how long until its limits reset, without a weekday", async () => {
  const { container } = await start(() => [
    account("a", win("7d", 58, 6 * 24 * 60 * minute + 120 * minute)),
  ]);
  const row = container.querySelector(".gateway-ui-account");
  assert.match(row?.textContent ?? "", /58% left · resets in 6d 2h/u);
  assert.match(
    container.querySelector(".pool-capacity-row")?.textContent ?? "",
    /resets in 6d 2h/u
  );
});

test("a five-hour limit read a day ago is over, whatever reset it names", async () => {
  const { container, section } = await start(() =>
    readBefore(26, account("a", win("7d", 60), win("5h", 38)))
  );
  const row = container.querySelector(".gateway-ui-account");
  assert.match(row?.textContent ?? "", /5-hourreset since this reading/u);
  for (const place of [
    row,
    section(),
    container.querySelector(".pool-capacity"),
  ]) {
    assert.ok(place);
    assert.doesNotMatch(place.textContent ?? "", /38%/u);
  }
});

test("a lab with one limit shows its age beside the name, like a lab with two", async () => {
  const { section } = await start(() =>
    readBefore(3, account("a", win("7d", 60)))
  );
  assert.match(
    section()?.querySelector("h3")?.textContent ?? "",
    /read 3h ago/u
  );
  assert.equal(section()?.textContent?.match(/read 3h ago/gu)?.length, 1);
});

const unread = (kind: string): Account => ({
  ...account(kind),
  kind,
  limits: { signals: {}, windows: [] },
});

test("labs whose limits are not read are named instead of left out", async () => {
  const { section } = await start(() => [
    account("a", win("7d", 60)),
    unread("xai"),
    unread("antigravity"),
  ]);
  assert.match(
    section()?.textContent ?? "",
    /Limits not tracked: xAI, Antigravity/u
  );
  assert.equal(section()?.querySelectorAll("h3").length, 1);
});

const accountAge = (container: Element) =>
  container.querySelector(".gateway-ui-account .gateway-ui-window-age")
    ?.textContent;

test("an account's old limits show their age, and fresh ones do not", async () => {
  const old = await start(() => readBefore(26, account("a", win("7d", 60))));
  assert.equal(accountAge(old.container), "read 1d 2h ago");
});

test("an account's fresh limits show no age", async () => {
  const fresh = await start(() => [account("a", win("7d", 60))]);
  assert.ok(fresh.container.querySelector(".gateway-ui-account"));
  assert.equal(accountAge(fresh.container), undefined);
});

const advance = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(minute);
  });
};

test("the visible page rereads only the proxy list, never overlaps, and hides a failed refresh", async () => {
  let reads = 0;
  const next = Promise.withResolvers<Account[]>();
  const { section, host } = await start(async () => {
    reads += 1;
    if (reads === 2) {
      return await next.promise;
    }
    return [account("a", win("7d", reads === 1 ? 35 : 85))];
  });
  const initial = host.calls.length;

  await advance();
  assert.equal(reads, 2);
  assert.equal(section(), null);
  await advance();
  assert.equal(reads, 2);
  await act(async () => {
    next.reject(new Error("Offline"));
    await Promise.resolve();
  });
  assert.equal(section(), null);
  await advance();
  assert.match(section()?.textContent ?? "", /Weekly85%/u);
  assert.deepEqual(
    host.calls
      .slice(initial)
      .map((c) => c.functionId)
      .toSorted(),
    [accountsList.id, accountsList.id]
  );
});

test("named weeks and model-scoped extra weeks stay distinct from ordinary weekly readings", () => {
  const a = {
    ...account("a", win("7d_oi", 23), win("7d", 68)),
    modelLimits: {
      "claude-fable-5-2": limits(win("7d", 65), win("7d_oi", 12)),
      "claude-opus-5": limits(win("7d", 68)),
      unknown: limits(win("7d_oi", 77)),
    },
  };
  const b = {
    ...account(
      "b",
      win("7d_fable", 99),
      win("7d_sonnet", 20),
      win("7d_haiku", 25),
      win("7d_opus", 40)
    ),
    modelLimits: { "claude-fable-5": limits(win("7d_fable", 16)) },
  };
  const codex = {
    ...account(
      "c",
      { ...win("primary", 50), windowMinutes: 10_080 },
      { ...win("secondary", 70), windowMinutes: 300 },
      win("extra", 2)
    ),
    kind: "codex",
  };
  const groups = personalLimits([a, b, codex], SAMPLE_NOW);
  assert.deepEqual(
    groups.map((g) => g.rows.map((row) => [row.name, row.balance?.percent])),
    [
      [
        ["Weekly", 68],
        ["Fable", 14],
        ["Opus", 40],
        ["Sonnet", 20],
        ["Haiku", 25],
      ],
      [
        ["Session", 70],
        ["Weekly", 50],
      ],
    ]
  );
});

test("one subscription uses its latest observation and never revives an invalid one", () => {
  const a = { ...account("a", win("7d", 24)), email: "same@example.com" };
  const other = { ...account("b", win("7d", 88)), email: "SAME@example.com" };
  const row = (b: Account) => personalLimits([a, b], SAMPLE_NOW)[0]?.rows[0];
  assert.equal(row(other)?.balance, null);
  const latest = {
    ...other,
    limits: { ...other.limits, observedAt: stamp(0) },
  };
  assert.equal(row(latest)?.balance?.percent, 88);
  assert.equal(row(latest)?.segments.length, 1);
  for (const invalid of [
    { observedAt: stamp(1) },
    { status: "error" },
    { windows: [win("7d", 80, 0)] },
    { windows: [win("7d", 80, 8 * 24 * 60 * minute)] },
    { windows: [{ name: "7d", leftPercent: 42 }] },
  ]) {
    assert.equal(
      row({ ...latest, limits: { ...latest.limits, ...invalid } })?.balance,
      null
    );
  }
});

test("a weekly-only plan has no session row", async () => {
  const { section } = await start(() => [account("a", win("7d", 100))]);
  const block = section();
  assert.ok(block);
  assert.match(block.textContent ?? "", /Weekly100%/u);
  assert.doesNotMatch(block.textContent ?? "", /Session/u);
});
