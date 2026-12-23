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
  return { section, host };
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
  assert.match(block.textContent ?? "", /Weekly38%Resets in 2h 9mread 2h ago/u);
  assert.equal(block.querySelectorAll("button .pool-live-fill").length, 1);
  assert.doesNotMatch(block.textContent ?? "", /Fable|100%/u);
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
